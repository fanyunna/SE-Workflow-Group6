/**
 * 轻量 glob 支持：`**`、`*`、`?`、`{a,b}`。不依赖第三方 glob 库。
 *
 * 语义：
 * - 模式锚定到匹配基准目录（`*.ts` 只匹配基准目录下的文件；递归请写 `**\/*.ts`）。
 * - `**\/` 匹配零个或多个目录层级；结尾 `/**` 匹配目录下任意内容。
 * - `*` / `?` 不跨越 `/`；`{a,b}` 为同一层内的并集（不支持嵌套花括号）。
 * - 其余正则元字符按字面量匹配。
 */

/** 把 glob 模式转成锚定整串的正则表达式。非法模式（如未闭合花括号）按字面量处理。 */
export function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.replace(/\\/g, '/').replace(/^\.\/+/, '')
  return new RegExp(`^${globToRegexSource(normalized)}$`)
}

function globToRegexSource(pattern: string): string {
  let out = ''
  let i = 0
  while (i < pattern.length) {
    const ch = pattern[i]!
    if (ch === '*') {
      const next = pattern[i + 1]
      if (next === '*') {
        // `**`：吞掉连续星号
        let j = i + 2
        while (pattern[j] === '*') j++
        const afterSlash = pattern[j] === '/'
        const beforeIsSlashOrStart = i === 0 || pattern[i - 1] === '/'
        if (afterSlash && beforeIsSlashOrStart) {
          // `**/`：零个或多个目录层级
          out += '(?:[^/]+/)*'
          i = j + 1
          continue
        }
        if (j === pattern.length && i > 0 && pattern[i - 1] === '/') {
          // 结尾 `/**`：匹配该目录下任意内容（含空）
          out += '.*'
          i = j
          continue
        }
        // 其它 `**`：跨段通配
        out += '.*'
        i = j
        continue
      }
      out += '[^/]*'
      i += 1
      continue
    }
    if (ch === '?') {
      out += '[^/]'
      i += 1
      continue
    }
    if (ch === '{') {
      // 找同层最近的 `}`；支持 `{a,b}` 内嵌 `*`/`?`/`**`，但不支持嵌套花括号
      let depth = 0
      let end = -1
      for (let j = i; j < pattern.length; j++) {
        if (pattern[j] === '{') depth++
        else if (pattern[j] === '}') {
          depth--
          if (depth === 0) {
            end = j
            break
          }
        }
      }
      if (end > i) {
        const body = pattern.slice(i + 1, end)
        const alts = splitTopLevel(body, ',')
        if (alts.length > 1) {
          out += `(?:${alts.map((a) => globToRegexSource(a)).join('|')})`
          i = end + 1
          continue
        }
      }
      out += '\\{'
      i += 1
      continue
    }
    if (ch === ']' || ch === '[') {
      // 不支持字符类，一律按字面量
      out += '\\' + ch
      i += 1
      continue
    }
    out += escapeRegExpChar(ch)
    i += 1
  }
  return out
}

function splitTopLevel(body: string, sep: string): string[] {
  const parts: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of body) {
    if (ch === '{') depth++
    else if (ch === '}') depth--
    if (ch === sep && depth === 0) {
      parts.push(cur)
      cur = ''
      continue
    }
    cur += ch
  }
  parts.push(cur)
  return parts
}

function escapeRegExpChar(ch: string): string {
  return /[.*+?^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch
}

/** 判断一个已规范化的相对路径（POSIX `/` 分隔）是否匹配 glob。 */
export function matchGlob(pattern: string, relativePath: string): boolean {
  const normalizedPath = relativePath.replace(/\\/g, '/').replace(/^\.\/+/, '')
  return globToRegExp(pattern).test(normalizedPath)
}
