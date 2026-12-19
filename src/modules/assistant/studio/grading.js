// AI 工作台 · ⑧ 批改回流：把纸质卷的批改结果一次性录进来 → 自动汇总全班错因 → 喂给 ⑤⑥
// 录入格式都是大白话，支持三种写法；写进的是产品既有的 attempt 表，学情看板立刻能看到。
import * as data from '../../data/index.js';
import * as practice from '../../practice/index.js';
import * as analytics from '../../analytics/index.js';
import * as concept from '../../concept/index.js';
import * as compose from '../../compose/index.js';
import { humanError } from '../../../ui/errors.js';

export const GRADING_HINT = '一行一个学生，题号 + 对错。例：\n张三 1√ 2× 3√ 4√\n李四 1√ 2√ 3× 4√\n也支持「张三,√,×,√」或「张三 1对 2错」。';

const OK = /^(√|✓|对|正确|right|1|o|○|√)$/i;
const NO = /^(×|x|✗|错|错误|wrong|0|△)$/i;

/**
 * 解析批量批改文本（纯函数）。
 * 返回 { rows:[{student, marks:[{no, ok}]}], errors:[...], questionNumbers:[...] }
 */
export function parseGradingText(text) {
  const lines = String(text ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const rows = [];
  const errors = [];
  const numbers = new Set();
  for (const line of lines) {
    if (/^(姓名|学生|name|学号)\b/i.test(line)) continue;
    // 逗号 / 制表符分隔：张三,√,×,√
    if (/[,，\t]/.test(line) && !/\d+\s*[√×✓✗对错]/.test(line)) {
      const cells = line.split(/[,，\t]+/).map((x) => x.trim()).filter(Boolean);
      const student = cells.shift() ?? '';
      const marks = cells.map((c, i) => ({ no: i + 1, ok: OK.test(c) }));
      if (!student || !marks.length) { errors.push(`看不懂这一行：${line.slice(0, 40)}`); continue; }
      marks.forEach((m) => numbers.add(m.no));
      rows.push({ student, marks });
      continue;
    }
    // 姓名 + 题号对错：张三 1√ 2× 3√
    const m = /^([^\s\d√×✓✗对错,，]{1,16})\s+(.+)$/.exec(line);
    if (!m) { errors.push(`看不懂这一行：${line.slice(0, 40)}`); continue; }
    const student = m[1].trim();
    const rest = m[2];
    const re = /(\d{1,3})\s*[:：]?\s*([√×✓✗对错○△01]|right|wrong|正确|错误)/gi;
    const marks = [];
    for (const hit of rest.matchAll(re)) {
      const ok = OK.test(hit[2]) ? true : NO.test(hit[2]) ? false : null;
      if (ok === null) continue;
      const no = Number(hit[1]);
      marks.push({ no, ok });
      numbers.add(no);
    }
    if (!marks.length) { errors.push(`没读到「题号+对错」：${line.slice(0, 40)}`); continue; }
    rows.push({ student, marks });
  }
  return { rows, errors, questionNumbers: [...numbers].sort((a, b) => a - b) };
}

/** 把某个学生的 marks 对到卷子题号上（纯函数），缺的题不记，不造答案。 */
export function marksToAnswers(marks, items = [], questionMap = {}) {
  const byNo = new Map((marks ?? []).map((m) => [Number(m.no), Boolean(m.ok)]));
  const out = [];
  items.forEach((it, i) => {
    const no = i + 1;
    if (!byNo.has(no)) return;
    const ok = byNo.get(no);
    const q = questionMap[it.questionId] ?? {};
    const maxScore = Number(it.score ?? 5);
    out.push({
      questionId: it.questionId,
      answer: '',
      ratio: ok ? 1 : 0,
      correct: ok,
      auto: true,                 // 老师批过了，算进正确率分母（auto=false 会被当「待人工判」排除）
      score: ok ? maxScore : 0,
      maxScore,
      expected: String(q.parts?.[0]?.answer ?? ''),
      conceptIds: [...(q.conceptIds ?? [])],
    });
  });
  return out;
}

/** ⑧ 批量写入：每个学生一次 attempt，写完立刻交卷，学情看板/讲评包马上能读。 */
export async function applyGrading({ paperId, rows = [], questionMap = {} } = {}) {
  const paper = await compose.get(paperId);
  if (!paper) { const e = new Error('找不到这张卷子'); e.code = 'E_NOT_FOUND'; throw e; }
  const items = paper.items ?? [];
  const maxTotal = items.reduce((n, it) => n + (Number(it.score) || 0), 0);
  const created = [];
  const failures = [];
  for (const row of rows) {
    try {
      const answers = marksToAnswers(row.marks, items, questionMap);
      if (!answers.length) { failures.push(`${row.student}：没有对上卷子里的题号`); continue; }
      const a = await practice.startAttempt({
        paperId, source: 'paper', title: paper.title ?? '', studentName: row.student,
      });
      await data.put('attempt', { id: a.id, answers });
      await practice.submitAttempt(a.id, { maxTotal });
      created.push({ student: row.student, attemptId: a.id, answers: answers.length });
    } catch (err) {
      failures.push(`${row.student}：${humanError(err, '写入失败')}`);
    }
  }
  return { created, failures, paperId, questionCount: items.length };
}

/**
 * ⑧ 汇总：把这次批改变成和 analytics.report 同形状的数据，
 * 直接传给 ⑤ 错题作业 / ⑥ 讲评包，不用老师再点一遍「分析」。
 */
export async function summarizeGrading({ paperId = '', days = 30 } = {}) {
  const all = (await data.list('attempt', { limit: 5000 })).rows;
  const attempts = paperId ? all.filter((a) => String(a.paperId ?? '') === String(paperId)) : all;
  const questionMap = {};
  for (const a of attempts) {
    for (const ans of a.answers ?? []) {
      if (!ans.questionId || questionMap[ans.questionId]) continue;
      const q = await data.get('question', ans.questionId).catch(() => null);
      if (q) questionMap[ans.questionId] = q;
    }
  }
  const nodes = await concept.list().catch(() => []);
  const qStats = analytics.byQuestion(attempts, questionMap);
  const cStats = analytics.byConcept(attempts, questionMap, nodes);
  return {
    scope: paperId ? `这张卷子` : `最近 ${days} 天`,
    attempts: attempts.length,
    overview: analytics.summarize(attempts),
    questions: qStats,
    hardest: analytics.hardest(qStats, 6),
    concepts: cStats,
    weakestConcepts: analytics.weakestConcepts(cStats, 6),
    students: analytics.byStudent(attempts),
    daily: analytics.daily(attempts, days),
    questionMap,
  };
}
