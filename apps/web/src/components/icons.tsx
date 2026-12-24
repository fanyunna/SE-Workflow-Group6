import type { SVGProps } from 'react'

/** 内联 SVG 图标，避免引入图标依赖。路径参考设计稿 workflow-ui.html。 */
export const ICON_PATHS = {
  panel: 'M3 4h18v16H3z M9 4v16',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  folder: 'M2 19V5h7l2 3h11l-2 11z M2 11h19',
  right: 'M9 5l7 7-7 7',
  left: 'M15 5l-7 7 7 7',
  down: 'M5 9l7 7 7-7',
  up: 'M5 15l7-7 7 7',
  file: 'M5 3h9l5 5v13H5z M14 3v6h5 M8 13h8 M8 17h6',
  doc: 'M4 5h6l2 2 2-2h6v15h-6l-2 1-2-1H4z M12 7v14',
  users: 'M14 21v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2M8 3a4 4 0 1 0 .1 0 M16 4a4 4 0 0 1 0 7 M17 14q5 1 5 7',
  settings: 'M4 6h8m4 0h4M4 18h3m4 0h9 M4 12h11m4 0h1 M12 4h4v4h-4z M7 16h4v4H7z M15 10h4v4h-4z',
  flow: 'M9 3h6v5H9zM3 16h6v5H3zM15 16h6v5h-6z M12 8v4M6 16v-4h12v4',
  play: 'M7 4l13 8-13 8z',
  pause: 'M8 5v14M16 5v14',
  stop: 'M5 5h14v14H5z',
  check: 'M5 12l4 4L19 6',
  circle: 'M12 2a10 10 0 1 1-.01 0 M7 12l3 3 7-7',
  close: 'M5 5l14 14M19 5 5 19',
  chat: 'M4 4h16v13H9l-5 4z M8 9h8M8 13h5',
  idea: 'M8 16q0-2-2-4a7 7 0 1 1 12 0q-2 2-2 4zM9 20h6',
  review: 'M3 3h14v6M3 3v18h8 M6 8h7M6 12h4 M16 12a4 4 0 1 0 .1 0 M19 19l3 3',
  code: 'M8 6l-6 6 6 6M16 6l6 6-6 6M14 4l-4 16',
  box: 'M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5M12 12v10M7 5l9 5',
  fit: 'M8 4H4v4 M16 4h4v4 M4 16v4h4 M20 16v4h-4',
  zoom: 'M10 3a7 7 0 1 0 .1 0M15 15l6 6',
  clock: 'M12 2a10 10 0 1 0 .01 0 M12 6v6l4 2',
  shield: 'M12 2l8 3v6q0 7-8 11-8-4-8-11V5z M8 11l3 3 5-5',
  terminal: 'M4 5l7 7-7 7 M13 19h7',
  layers: 'M12 3 2 8l10 5 10-5zM2 12l10 5 10-5M2 16l10 5 10-5',
  arrow: 'M4 12h16 M14 6l6 6-6 6',
  model: 'M5 5h14v14H5z M9 9h6v6H9z M9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3',
  more: 'M5 12h.1M12 12h.1M19 12h.1',
  branch: 'M6 3v12m0 0a3 3 0 1 0 .1 0M18 3a3 3 0 1 0 .1 0M18 9q0 5-6 5t-6 2',
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
  spark: 'M10 3q0 9 8 10-8 1-8 9-1-8-8-9 7-1 8-10zM19 2v6m-3-3h6',
  alert: 'M12 3 2 20h20z M12 9v5 M12 17h.1',
  xcircle: 'M12 2a10 10 0 1 1-.01 0 M8 8l8 8 M16 8l-8 8',
  copy: 'M9 9h11v11H9z M5 15V4h11',
  refresh: 'M20 11a8 8 0 0 0-14-5L4 8 M4 4v4h4 M4 13a8 8 0 0 0 14 5l2-2 M20 20v-4h-4',
  info: 'M12 2a10 10 0 1 1-.01 0 M12 11v6 M12 7h.1',
  list: 'M8 6h13M8 12h13M8 18h13 M3 6h.1M3 12h.1M3 18h.1',
  map: 'M9 3 3 5v16l6-2 6 2 6-2V3l-6 2-6-2z M9 3v16 M15 5v16',
  search: 'M10 3a7 7 0 1 0 .1 0 M15 15l6 6',
  edit: 'M4 20h4L20 8l-4-4L4 16z M14 6l4 4',
  send: 'M22 2 11 13 M22 2l-7 20-4-9-9-4z',
  trash: 'M4 7h16 M9 7V4h6v3 M6 7l1 13h10l1-13',
  external: 'M14 4h6v6 M20 4l-9 9 M20 14v5H5V5h5',
  wrench: 'M14 6a4 4 0 0 0-5 5L3 17l4 4 6-6a4 4 0 0 0 5-5l-3 3-3-3z',
  lock: 'M6 11h12v10H6z M8 11V7a4 4 0 0 1 8 0v4',
  history: 'M3 12a9 9 0 1 0 3-6.7L3 8 M3 3v5h5 M12 7v5l4 2',
  home: 'M3 11l9-8 9 8 M5 10v10h14V10 M9 20v-6h6v6',
} as const

export type IconName = keyof typeof ICON_PATHS

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name'> {
  name: IconName
  /** 提供 title 时图标作为有语义的图片暴露给辅助技术；否则视为装饰。 */
  title?: string
  size?: number
}

export function Icon({ name, title, className, size, ...rest }: IconProps) {
  const props: SVGProps<SVGSVGElement> = {
    className: className ?? 'ico',
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.7,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    focusable: 'false',
    'aria-hidden': title ? undefined : true,
    role: title ? 'img' : undefined,
    ...(size ? { width: size, height: size } : {}),
    ...rest,
  }
  return (
    <svg {...props}>
      {title ? <title>{title}</title> : null}
      <path d={ICON_PATHS[name]} />
    </svg>
  )
}

export function Logo({ size = 31 }: { size?: number }) {
  return (
    <svg className="logo" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <rect width="32" height="32" rx="9" fill="#345be5" />
      <path d="M7 9h11l6 6H13l-6 6h11l6-6" fill="none" stroke="white" strokeWidth="2.7" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  )
}
