// 问句优先路由（纯函数）：决定同一输入框里的一句话该走对话还是备课任务。
// 放在界面层而不是改 studio.route，避免影响题库页「交给 AI 出卷」等其他调用方。
// 数学老师常问「二次函数怎么讲」——「怎么讲」在 studio 的动作词表里属于讲评包，
// 但这里是求教，不是要生成讲评包；所以明确的"产出型任务词"优先，其余求教语气走对话。

const TASK_WORDS = /(出卷|组卷|练习卷|试卷|出一份|出一套|命题|来一套|出几道|挑几道|导出|打印|答题纸|发给学生|下载|教案|课件|ppt|页纲|随堂提问|备课|教学设计|材料|截图|图片变题|导入题目|批改|阅卷|录入成绩|录分|换一题|换题|替换这道题|平行卷|同款卷|ab卷|不重样)/i;
const QUESTION_WORDS = /(怎么|如何|为什么|讲讲|讲一讲|思路|讲法|变式|分析|错因|易错点|区别|怎么办|帮我看|能不能|可不可以|吗|呢|找.{0,12}题|几道|推荐|有哪些)/;

export function isQuestion(text = '') {
  const t = String(text ?? '').trim();
  if (!t) return false;
  if (/[?？]\s*$/.test(t)) return true;
  if (TASK_WORDS.test(t)) return false;
  return QUESTION_WORDS.test(t);
}

export function describe() {
  return { id: 'assistant-question-route', taskFirst: true };
}
