// 知识体系 → 讲义 的桥。
// 只负责把 concept 节点 / 先修边 / 题库覆盖情况，翻译成「普通讲义块」；
// 不碰渲染层、不写库、不引依赖，方便单测，也避免别的 AI 把逻辑塞进渲染函数。

const txt = (v) => String(v ?? '').trim();

/** 下拉选项：按模块分组排好，label 让人一眼看得出是哪个模块的哪个知识点 */
export function conceptChoices(nodes = [], { subject = null } = {}) {
  return (nodes ?? [])
    .filter((n) => n && n.id)
    .filter((n) => (subject ? (n.subject ?? 'math') === subject : true))
    .map((n) => ({
      value: txt(n.id),
      label: `${txt(n.module) ? txt(n.module) + ' / ' : ''}${txt(n.name) || '未命名知识点'}`,
      module: txt(n.module),
      name: txt(n.name),
    }))
    .sort((a, b) => a.module.localeCompare(b.module, 'zh') || a.name.localeCompare(b.name, 'zh'));
}

/** 生成一张带知识体系信息的知识卡（仍是 lecture 的 knowledge 块，Word 导出照常可用） */
export function knowledgeCardFromConcept({
  node = {}, prereqNames = [], nextNames = [], questionCount = 0, sampleCount = 0,
} = {}) {
  const name = txt(node.name) || '知识点';
  const title = (txt(node.module) ? `${txt(node.module)} · ${name}` : name).slice(0, 100);
  const lines = [
    `【知识点】${name}`,
    txt(node.module) ? `【所属模块】${txt(node.module)}` : '',
    txt(node.chapterPath) ? `【教材位置】${txt(node.chapterPath)}` : '',
    txt(node.note) ? `【核心结论】${txt(node.note)}` : '',
    txt(node.formula) ? `【公式】${txt(node.formula)}` : '',
    prereqNames.length ? `【先修】${prereqNames.map(txt).filter(Boolean).join('、')}` : '【先修】暂无记录（可到「知识体系」补）',
    nextNames.length ? `【后续】${nextNames.map(txt).filter(Boolean).join('、')}` : '【后续】暂无记录',
    `【题库覆盖】已挂 ${Math.max(0, Number(questionCount) || 0)} 道题${sampleCount ? `，本讲选了 ${sampleCount} 道典型题` : ''}`,
    '',
    '【讲解要点】在这里补定义、易错点或自己的讲法。',
  ].filter((x) => x !== '');
  return {
    type: 'knowledge',
    conceptId: txt(node.id),
    title,
    text: lines.join('\n').slice(0, 20000),
  };
}

/** 从题库行里挑挂了某个知识点的题（排除被替代的旧版题） */
export function pickConceptQuestions(rows = [], conceptId, limit = 2) {
  const n = Math.max(0, Math.min(10, Number(limit) || 0));
  if (!conceptId || !n) return [];
  return (rows ?? [])
    .filter((r) => r?.id && !r.supersededBy && (r.conceptIds ?? []).includes(conceptId))
    .slice(0, n)
    .map((r) => String(r.id));
}

/** 一份讲义引用了哪些知识点（去重），用于「知识覆盖」提示 */
export function conceptRefsInLecture(blocks = []) {
  const seen = new Set();
  const out = [];
  for (const b of blocks ?? []) {
    const id = txt(b?.conceptId);
    if (b?.type !== 'knowledge' || !id || seen.has(id)) continue;
    seen.add(id);
    out.push({ conceptId: id, title: txt(b.title) || '知识卡' });
  }
  return out;
}
