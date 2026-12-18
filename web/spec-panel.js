// 没有关联项目的临时输入只在当前页面保留版本，不混入其他项目。
const scratchVersions = [];
function recordScratch(before, after) {
  if (scratchVersions.length && scratchVersions.at(-1).text !== before) scratchVersions.length = 0;
  for (const text of [before, after]) {
    if (text && text !== scratchVersions.at(-1)?.text)
      scratchVersions.push({text, at:new Date().toLocaleString()});
  }
}

async function openCurrentSpec(exportMarkdown) {
  const text = $("#specText").value.trim();
  if (approvedRequirements?.text === text) {
    try {
      const session = await api("/api/workflow-session?id="+encodeURIComponent(approvedRequirements.id));
      if (session.state.draft.trim() !== text) throw new Error("会话已更新，请重新载入规格");
      return openSpecPanel(session, null, exportMarkdown);
    } catch(e) { alert(e.message); return; }
  }
  return openSpecPanel(null, null, exportMarkdown);
}

// 需求会话和规格页共享。正文只以纯文本展示，报告中的位置按原文行号计算。
async function openSpecPanel(session = null, container = null, exportMarkdown = null) {
  const input = $("#specText");
  const original = input.value;
  const source = session ? session.state.draft :
    (/^\s*[\[{]/.test(original) || !original.trim()
      ? buildSpecMarkdown(state.spec, original, state.traceReport?.rows || []) : original);
  const dialog = document.createElement("dialog");
  dialog.className = "spec-review";
  dialog.innerHTML = `
    <style>
      .spec-review {width:min(1080px,96vw);padding:22px;border:1px solid #c6d4dd;border-radius:16px;color:#193347;background:white;margin:auto;max-height:92vh}
      .spec-review::backdrop {background:#0e223866}
      .spec-review header,.spec-review footer {display:flex;gap:8px;align-items:center;flex-wrap:wrap;background:none;padding:0;position:static}
      .spec-review strong {font-size:18px;margin-right:auto}
      .spec-review [data-summary] {margin:14px 0;padding:12px;background:#eef6fa;border-radius:8px}
      .spec-review .review-grid {display:grid;grid-template-columns:185px minmax(0,1fr);gap:16px;margin-bottom:12px}
      .spec-review nav {display:flex;flex-direction:column;gap:4px}
      .spec-review nav button,.spec-review [data-issues] button {text-align:left;white-space:normal;height:auto;justify-content:start;padding:8px;width:100%;background:#f4f8fa;color:#24586a;border:1px solid transparent;border-radius:6px}
      .spec-review button[data-level=error] {color:#9b3020;background:#fff1ec}
      .spec-review button[data-level=warning] {color:#805114;background:#fff7df}
      .spec-review button:hover {border-color:#348497}
      .spec-review [data-issues] {max-height:24vh;overflow:auto;display:grid;gap:4px;margin-bottom:10px}
      .spec-review textarea {width:100%;height:39vh;min-height:180px;font:14px/1.7 Consolas,monospace;color:#193347;background:white;padding:12px;resize:vertical}
      .spec-review [role=status] {color:#974328;white-space:pre-wrap}
      @media(max-width:650px){.spec-review .review-grid {grid-template-columns:1fr}.spec-review nav {display:grid;grid-template-columns:repeat(3,1fr)}}
    </style>
    <header><strong>需求规格质量报告</strong><button data-check>重新检测</button><button data-report>导出报告</button><button data-close>关闭</button></header>
    <div data-summary>正在检查…</div>
    <div class="review-grid"><nav aria-label="章节目录"></nav><div>
      <div data-issues></div><textarea aria-label="规格正文" readonly></textarea>
    </div></div><footer></footer><div role="status"></div>`;
  document.body.append(dialog);
  dialog.showModal();
  const el = s => dialog.querySelector(s);
  const box = el("textarea"), status = el("[role=status]");
  let report, text = source.replace(/\r\n?/g, "\n");
  box.value = text;
  const projectId = state.project?.id;
  const footer = el("footer");
  footer.innerHTML = '<button data-full>全文</button><button class="primary" data-save>保存修改</button><span class="hint" data-mode></span>';
  let range = null, saved = text, saving = false;
  box.readOnly = false;
  if (!projectId && !session) el("[data-mode]").textContent="未关联项目，仅保留在本页";
  function collect() {
    if (range) text = range.prefix + box.value + range.suffix;
    else text = box.value;
    return text;
  }
  function dirty() { return collect() !== saved; }
  function leave(e) { if(dirty()) { e.preventDefault(); e.returnValue = ""; } }
  window.addEventListener("beforeunload", leave);
  dialog.oncancel = e => { if(saving || (dirty() && !confirm("放弃未保存的修改？"))) e.preventDefault(); };
  function showChapter(c, line) {
    collect();
    const lines = text.split("\n");
    const headings = lines.map(s => s.match(/^##\s+(?:[\d.、．]+\s+)?(.+?)\s*$/)?.[1]);
    let start = headings.indexOf(c?.name);
    if (c && start === -1 && !report.legacy) {
      const later = report.chapters.slice(report.chapters.indexOf(c)+1).map(x=>x.name);
      start = headings.findIndex(h => later.includes(h));
      if (start < 0) start = lines.length;
      lines.splice(start,0,"## "+(report.chapters.indexOf(c)+1)+" "+c.name,"");
      text = lines.join("\n");
      el("[data-summary]").textContent = "已插入缺失章节，请补充正文并保存";
    }
    range = null;
    if (start >= 0) {
      let end = lines.findIndex((s,i) => i>start && /^#{1,2}\s/.test(s));
      if (end < 0) end = lines.length;
      range = {prefix:start ? lines.slice(0,start).join("\n")+"\n" : "",
        suffix:end < lines.length ? "\n"+lines.slice(end).join("\n") : ""};
      box.value = lines.slice(start,end).join("\n");
    } else box.value = text;
    el("[data-mode]").textContent = range ? "编辑 · "+c.name : "编辑 · 全文";
    locate(Math.max(1, (line || start+1) - Math.max(0,start)));
  }
  box.oninput = () => { collect(); el("[data-summary]").textContent = "正文已修改，请重新检测"; };
  el("[data-full]").onclick = () => showChapter(null);
  let restoreIndex = null;
  el("[data-save]").onclick = async () => {
    if (saving) return;
    if (!dirty()) {status.textContent="正文没有变化";return;}
    saving = true;
    box.readOnly = true;
    status.textContent = "保存中…";
    try {
      if (state.project?.id !== projectId || (!container && input.value !== original))
        throw new Error("当前项目或正文已变化，请保留修改并重新打开");
      if (!await check()) return;
      if (report.errors && session?.state.phase !== "approved") {
        if (restoreIndex !== null) throw new Error("该版本未通过检查，请先修正阻断问题");
        if (!confirm("检测到 "+report.errors+" 项阻断问题，仍保存为草稿？")) return;
      }
      if (!collect().trim()) throw new Error("正文不能为空");
      let updated, result;
      if (session) {
        updated = await api("/api/workflow-session",{id:session.id,revision:session.revision,action:restoreIndex === null ? "edit-spec" : "restore-spec",index:restoreIndex,draft:text});
        if (updated.stale) throw new Error("会话已更新，请保留修改并重新载入");
        result = {spec_text:updated.state.draft,changes:updated.edit.changes};
        if (!container) result.spec = (await api("/api/spec/parse",{spec_text:result.spec_text})).spec;
        if (container) showWorkflowSession(container,updated);
        else refreshRequirementSessionViews(updated);
      } else {
        result = await api("/api/spec/revise",{before:saved,draft:text});
      }
      if (!container) {
        const {removed,added,changed} = result.changes;
        const manual = [...new Set([...specManual,...added,...changed])].filter(id=>!removed.includes(id));
        if (projectId && !session) {
          clearTimeout(entrySaveTimer);
          await api("/api/project/entry",{project_id:projectId,entry:{...collectEntry(),spec_text:result.spec_text,spec_manual:manual}});
        }
        if (!session && !projectId) recordScratch(saved,result.spec_text);
        input.value = result.spec_text;
        approvedRequirements = updated?.state.phase === "approved" ? {id:updated.id,text:input.value.trim()} : null;
        state.spec = result.spec;
        specManual = manual;
        state.tasks.forEach(t=>{t.source_refs=(t.source_refs||[]).filter(r=>!removed.includes(r.req_id));});
        renderSpec(); updateCounts();
        if (session) scheduleEntrySave();
      }
      dialog.close();
      if (updated?.publish_error) alert(updated.publish_error);
      if (!container && state.tasks.length) await rePlan();
    } catch(e) {status.textContent=e.message;}
    finally {saving=false;box.readOnly=false;restoreIndex=null;}
  };
  function locate(line) {
    const lines = box.value.split("\n");
    const offset = line > 1 ? lines.slice(0, line-1).join("\n").length + 1 : 0;
    box.focus();
    box.setSelectionRange(offset, offset + (lines[line-1] || "").length);
    box.scrollTop = Math.max(0, (line-3)*parseFloat(getComputedStyle(box).lineHeight));
  }
  const detail = i => [i.level === "error" ? "✕ 阻断" : "△ 建议", i.chapter, i.req_id,
    i.line && "第"+i.line+"行", i.reason, i.advice].filter(Boolean).join(" · ");
  async function check() {
    const hasScratch = scratchVersions.at(-1)?.text === saved;
    el("[data-history]").hidden = !(session || projectId || hasScratch);
    collect();
    status.textContent = "";
    try {
      const checked = text;
      const data = await api("/api/spec/quality", {spec_text:checked, require_template:session ? !!session.state.template_required : true});
      if (checked !== collect()) {status.textContent="正文已变化，请重新检测";return false;}
      report = data.report;
      el("[data-summary]").textContent = (report.legacy ? "旧格式兼容模式 · " : "") +
        "章节完整度 "+report.complete+"/9　需求 "+report.total+" 条　阻断 "+report.errors+" 项　建议 "+report.warnings+" 项";
      const labels = {ok:"✓ 正常", warning:"△ 建议", error:"✕ 错误", legacy:"— 旧版"};
      el("nav").innerHTML = report.chapters.map((c,i) => '<button data-level="'+c.status+'">'+
        (i+1)+'. '+esc(c.name)+'　'+labels[c.status]+'</button>').join("");
      el("nav").querySelectorAll("button").forEach((b,i) => b.onclick = () => showChapter(report.chapters[i]));
      el("[data-issues]").innerHTML = report.issues.map(i => '<button data-level="'+i.level+'">'+esc(detail(i))+'</button>').join("");
      el("[data-issues]").querySelectorAll("button").forEach((b,i) => b.onclick = () => { const item=report.issues[i]; showChapter(report.chapters.find(c=>c.name===item.chapter),item.line); });
      return true;
    } catch(e) { status.textContent = e.message; return false; }
  }
  el("[data-check]").onclick = check;
  el("[data-report]").onclick = async () => {
    if (!await check()) return;
    if (report) downloadTextFile("需求规格质量报告.md", "# 需求规格质量报告\n\n"+el("[data-summary]").textContent+
      "\n\n"+report.issues.map(i => "- "+detail(i)).join("\n"));
  };
  el("[data-close]").onclick = () => { if (!saving && (!dirty() || confirm("放弃未保存的修改？"))) dialog.close(); };
  dialog.onclose = () => {window.removeEventListener("beforeunload",leave);dialog.remove();};
  footer.insertAdjacentHTML("beforeend", `
    <button data-history hidden>版本记录</button>
    <button data-file="md">Markdown</button><button data-file="docx">Word</button>
    <button data-file="print">打印 / PDF</button>`);
  el("[data-history]").onclick = async () => {
    try {
      const versions = session || projectId
        ? (await api("/api/spec/history",session ? {id:session.id} : {project_id:projectId})).versions
        : scratchVersions;
      if (!versions.length) { status.textContent="暂无已保存的版本"; return; }
      const history = document.createElement("dialog");
      history.className="spec-review";
      history.innerHTML = '<header><strong>版本记录</strong><select aria-label="选择版本"></select><button data-view>查看</button><button data-compare>与当前正文对比</button><button data-restore>恢复为新版本</button><button data-back>返回</button></header><pre style="max-height:60vh;overflow:auto;white-space:pre-wrap"></pre>';
      dialog.append(history);
      const pick=history.querySelector("select"), preview=history.querySelector("pre");
      versions.forEach((v,i)=>pick.add(new Option("V"+(i+1)+" · "+v.at,i)));
      pick.selectedIndex=Math.max(0,versions.length-2);
      const chosen=()=>versions[pick.selectedIndex].text;
      pick.onchange=history.querySelector("[data-view]").onclick=()=>{preview.textContent=chosen();};
      history.querySelector("[data-compare]").onclick=async()=>{
        try {
          const {changes,diff}=await api("/api/spec/compare",{before:chosen(),after:collect()});
          preview.textContent=["从所选版本到当前正文","新增："+changes.added.join("、"),"删除："+changes.removed.join("、"),
            "修改："+changes.changed.join("、"),"",diff || "正文一致"].join("\n");
        } catch(e) {preview.textContent=e.message;}
      };
      history.querySelector("[data-restore]").onclick=async()=>{
        if (dirty()) { preview.textContent="请先保存或放弃当前修改，再恢复历史版本。";return; }
        if (chosen().trim()===saved.trim()) {preview.textContent="已是当前版本";return;}
        if (!confirm("恢复所选内容并保存为新版本？原有历史将保留。")) return;
        restoreIndex=pick.selectedIndex;
        range=null;
        box.value=chosen();
        history.close();
        await el("[data-save]").onclick();
        if (dialog.open) {box.value=text=saved;range=null;}
      };
      history.querySelector("[data-back]").onclick=()=>history.close();
      history.onclose=()=>history.remove();
      history.showModal();pick.onchange();
    } catch(e) {status.textContent=e.message;}
  };
  dialog.querySelectorAll("[data-file]").forEach(button=>button.onclick=async()=>{
    if (!await check()) return;
    const approved = session?.state.phase==="approved" && !dirty() && !report.errors;
    const version = (approved ? "已批准" : "草稿") + " · " +
      (!dirty() && session?.state.spec_version?.slice(0,12) || report.version);
    const name = "需求规格说明书_"+mdSafeName(text.split("\n")[0].replace(/^#\s*(需求规格说明书\s*·\s*)?/,"").slice(0,60),"spec");
    const format = button.dataset.file;
    if (!confirm(el("[data-summary]").textContent+"\n将按「"+version+"」导出，继续吗？")) return;
    try {
      const output = report.export_text;
      if (format==="md") {
        if(exportMarkdown) exportMarkdown(output,version);
        else downloadTextFile(name+".md","> "+version+"\n\n"+output);
      } else if (format==="docx") {
        const res=await fetch(API_BASE+"/api/spec/docx",{method:"POST",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({spec_text:output,version})});
        if(!res.ok) throw new Error((await res.json()).error);
        const link=document.createElement("a");
        link.href=URL.createObjectURL(await res.blob());link.download=name+".docx";link.click();
        setTimeout(()=>URL.revokeObjectURL(link.href),30000);
      } else printSpecDocument(output,version);
    } catch(e) { status.textContent=e.message; }
  });
  await check();
}

function printSpecDocument(text, version) {
  const win=window.open("","_blank");
  if(!win) throw new Error("请允许本页打开打印窗口");
  const lines=text.split("\n").filter(l=>!l.startsWith("<!-- req-high-water:"));
  const title=lines[0]?.startsWith("# ") ? lines.shift().slice(2) : "需求规格说明书";
  const toc=lines.filter(l=>l.startsWith("## ")).map(l=>"<p>"+esc(l.slice(3))+"</p>").join("");
  win.document.write('<!doctype html><meta charset="utf-8"><title>'+esc(title)+'</title><style>'+
    '@page{size:A4;margin:22mm;@bottom-center{content:counter(page)}}body{font:12pt/1.6 serif;overflow-wrap:anywhere}'+
    'section{break-after:page}h2,h3{break-after:avoid}p{white-space:pre-wrap;margin:0 0 6pt}</style>'+
    '<section><h1>'+esc(title)+'</h1><p>'+esc(version)+'</p></section><section><h2>目录</h2>'+ (toc||"规格正文") +'</section>'+
    lines.map(l=>l.startsWith("## ")?'<h2>'+esc(l.slice(3))+'</h2>':l.startsWith("### ")?'<h3>'+esc(l.slice(4))+'</h3>':'<p>'+esc(l)+'</p>').join(""));
  win.document.close();
  win.focus();win.print();
}
