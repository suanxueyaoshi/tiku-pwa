// 高中数学（含春考）知识树种子 · 2026-10-25
// 97 个节点、约 160 条先修边。level 只是初始估计，实际层级由 graph.levels() 计算。
// 原则：先修边只从"更基础"指向"更后面"，不允许成环（test 会验）。

export const MATH_GRAPH = {
  subject: 'math',
  nodes: [
    /* ---------- 集合与逻辑 ---------- */
    { id: 'jihe', name: '集合', module: '集合与逻辑', level: 1, note: '把确定的对象看成一个整体，研究元素与集合的关系。', formula: 'a∈A，a∉A', prereq: [] },
    { id: 'jihe_guanxi', name: '集合间的基本关系', module: '集合与逻辑', level: 2, note: '子集、真子集、集合相等，空集是任何集合的子集。', formula: 'A⊆B，A⊊B，A=B', prereq: ['jihe'] },
    { id: 'jihe_yunsuan', name: '集合的基本运算', module: '集合与逻辑', level: 2, note: '交集、并集、补集，常与不等式结合求范围。', formula: 'A∩B，A∪B，∁UA', prereq: ['jihe'] },
    { id: 'luoji', name: '常用逻辑用语', module: '集合与逻辑', level: 1, note: '命题、逻辑联结词、量词，是证明题的语言基础。', formula: 'p⇒q，p⇔q', prereq: [] },
    { id: 'chongfen', name: '充分条件与必要条件', module: '集合与逻辑', level: 2, note: '由 p⇒q 判断充分/必要/充要，注意方向。', formula: 'p⇒q 则 p 充分、q 必要', prereq: ['luoji', 'jihe'] },
    { id: 'quantifier', name: '全称量词与存在量词', module: '集合与逻辑', level: 2, note: '全称命题的否定是特称命题，条件与结论都要否定。', formula: '∀x∈M,p(x)；∃x∈M,¬p(x)', prereq: ['luoji'] },

    /* ---------- 数与不等式 ---------- */
    { id: 'shiyu', name: '数与式', module: '数与不等式', level: 1, note: '实数、代数式、因式分解与配方，是后面所有运算的地基。', formula: 'a²−b²=(a+b)(a−b)', prereq: [] },
    { id: 'fangcheng', name: '一元二次方程', module: '数与不等式', level: 1, note: '判别式判断根的情况，韦达定理处理两根关系。', formula: 'Δ=b²−4ac；x₁+x₂=−b/a', prereq: ['shiyu'] },
    { id: 'bdengshi', name: '不等式性质', module: '数与不等式', level: 1, note: '不等式两边同加同乘的规则，解不等式的基础。', formula: 'a>b,b>c ⇒ a>c', prereq: ['shiyu'] },
    { id: 'jiben_bdengshi', name: '基本不等式', module: '数与不等式', level: 2, note: '一正二定三相等；积定和最小、和定积最大。', formula: '√(ab) ≤ (a+b)/2（a,b>0）', prereq: ['bdengshi'] },
    { id: 'erci_bdengshi', name: '一元二次不等式', module: '数与不等式', level: 2, note: '结合二次函数图象与方程根写解集。', formula: 'ax²+bx+c>0', prereq: ['fangcheng', 'bdengshi'] },
    { id: 'budengshi_zonghe', name: '不等式综合', module: '数与不等式', level: 6, note: '不等式证明、恒成立、最值综合，常与导数/数列结合。', formula: '', prereq: ['jiben_bdengshi', 'erci_bdengshi', 'daoshu_jizhi'] },

    /* ---------- 函数 ---------- */
    { id: 'hanshu', name: '函数的概念', module: '函数', level: 2, note: '定义域、值域、对应法则；函数是高中数学的主线。', formula: 'y=f(x)，x∈D', prereq: ['jihe', 'bdengshi'] },
    { id: 'hanshu_biaoshi', name: '函数的表示法', module: '函数', level: 3, note: '解析式、图象、表格三种表示，分段函数。', formula: '', prereq: ['hanshu'] },
    { id: 'dingyiyu', name: '定义域与值域', module: '函数', level: 3, note: '分母不为零、偶次根号非负、对数真数为正。', formula: '', prereq: ['hanshu'] },
    { id: 'dandiao', name: '函数的单调性', module: '函数', level: 3, note: '定义法：取值、作差、变形、定号、下结论；也可用导数。', formula: 'x₁<x₂ ⇒ f(x₁)<f(x₂)', prereq: ['hanshu', 'hanshu_biaoshi'] },
    { id: 'qiou', name: '函数的奇偶性', module: '函数', level: 3, note: '先看定义域是否关于原点对称，再比较 f(−x) 与 f(x)。', formula: 'f(−x)=−f(x) 奇；f(−x)=f(x) 偶', prereq: ['hanshu'] },
    { id: 'hanshu_tuxiang', name: '函数图象变换', module: '函数', level: 4, note: '平移、伸缩、对称、翻折，读图与识图的基础。', formula: 'y=f(x−a) 右移 a', prereq: ['hanshu_biaoshi', 'dandiao'] },
    { id: 'miphan', name: '幂函数', module: '函数', level: 3, note: 'y=x^α 的图象与性质，α 的正负决定单调性。', formula: 'y=x^α', prereq: ['hanshu'] },
    { id: 'zhishu', name: '指数与指数幂', module: '函数', level: 3, note: '根式与分数指数幂互化，指数运算性质。', formula: 'a^m·a^n=a^(m+n)', prereq: ['hanshu', 'shiyu'] },
    { id: 'zhishu_hanshu', name: '指数函数', module: '函数', level: 4, note: 'a>1 递增，0<a<1 递减；过定点 (0,1)。', formula: 'y=a^x（a>0,a≠1）', prereq: ['zhishu', 'dandiao'] },
    { id: 'duishu', name: '对数与对数运算', module: '函数', level: 3, note: '对数是指数的逆运算，注意真数大于零。', formula: 'log_a(MN)=log_aM+log_aN', prereq: ['zhishu', 'hanshu'] },
    { id: 'duishu_hanshu', name: '对数函数', module: '函数', level: 4, note: '与指数函数互为反函数；过定点 (1,0)。', formula: 'y=log_a x', prereq: ['duishu', 'dandiao'] },
    { id: 'hanshu_lingdian', name: '函数与方程', module: '函数', level: 4, note: '零点存在定理；二分法求近似解。', formula: 'f(a)f(b)<0', prereq: ['hanshu', 'erci_bdengshi'] },
    { id: 'hanshu_moxing', name: '函数模型及应用', module: '函数', level: 4, note: '一次、二次、指数、对数模型；增长率与衰减。', formula: '', prereq: ['zhishu_hanshu', 'duishu_hanshu'] },
    { id: 'duigou', name: '对勾函数', module: '函数', level: 5, note: 'y=x+a/x 的图象与最值，基本不等式的图象版。', formula: 'y=x+a/x', prereq: ['jiben_bdengshi', 'hanshu_tuxiang'] },
    { id: 'hanshu_zonghe', name: '函数综合', module: '函数', level: 5, note: '指对幂、图象、零点、恒成立的综合题。', formula: '', prereq: ['zhishu_hanshu', 'duishu_hanshu', 'hanshu_tuxiang', 'hanshu_lingdian'] },

    /* ---------- 三角函数 ---------- */
    { id: 'renjiajiao', name: '任意角与弧度制', module: '三角函数', level: 2, note: '角度与弧度互化，终边相同的角。', formula: 'π=180°', prereq: ['shiyu'] },
    { id: 'sanjiao_gainian', name: '三角函数的概念', module: '三角函数', level: 3, note: '用单位圆定义 sin/cos/tan，判断各象限符号。', formula: 'sinα=y/r，cosα=x/r，tanα=y/x', prereq: ['renjiajiao', 'hanshu'] },
    { id: 'youdao', name: '诱导公式', module: '三角函数', level: 4, note: '奇变偶不变，符号看象限。', formula: 'sin(π−α)=sinα', prereq: ['sanjiao_gainian'] },
    { id: 'sanjiao_henghua', name: '三角恒等变换', module: '三角函数', level: 4, note: '和差角、二倍角、辅助角公式，化简与求值。', formula: 'sin2α=2sinαcosα', prereq: ['sanjiao_gainian', 'youdao'] },
    { id: 'sanjiao_tuxiang', name: '三角函数图象与性质', module: '三角函数', level: 4, note: '周期、振幅、相位；y=Asin(ωx+φ) 的变换。', formula: 'T=2π/|ω|', prereq: ['sanjiao_gainian', 'dandiao'] },
    { id: 'zhengxian_yuxian', name: '正弦定理与余弦定理', module: '三角函数', level: 4, note: '边角互化，解三角形与判断形状。', formula: 'a/sinA=b/sinB=c/sinC=2R', prereq: ['sanjiao_gainian', 'sanjiao_henghua'] },
    { id: 'jie_sanjiao', name: '解三角形', module: '三角函数', level: 5, note: '已知边角求未知边角、面积、实际测量。', formula: 'S=½ab·sinC', prereq: ['zhengxian_yuxian', 'sanjiao_tuxiang'] },
    { id: 'sanjiao_yingyong', name: '三角函数应用', module: '三角函数', level: 5, note: '简谐运动、潮汐、测量等实际问题。', formula: '', prereq: ['sanjiao_tuxiang', 'jie_sanjiao'] },
    { id: 'sanjiao_zonghe', name: '三角综合', module: '三角函数', level: 5, note: '恒等变换 + 图象 + 解三角形的综合题。', formula: '', prereq: ['sanjiao_henghua', 'sanjiao_tuxiang', 'jie_sanjiao'] },

    /* ---------- 数列 ---------- */
    { id: 'shulie', name: '数列的概念', module: '数列', level: 2, note: '通项公式与递推公式；数列是定义在正整数上的函数。', formula: 'a_n=f(n)', prereq: ['hanshu'] },
    { id: 'dengcha', name: '等差数列', module: '数列', level: 3, note: '通项、前 n 项和、中项性质。', formula: 'a_n=a₁+(n−1)d', prereq: ['shulie'] },
    { id: 'dengbi', name: '等比数列', module: '数列', level: 3, note: '通项、前 n 项和；注意 q=1 的分类。', formula: 'a_n=a₁q^(n−1)', prereq: ['shulie'] },
    { id: 'shulie_qiuhe', name: '数列求和', module: '数列', level: 4, note: '公式法、裂项相消、错位相减、分组求和。', formula: '', prereq: ['dengcha', 'dengbi'] },
    { id: 'shulie_ditui', name: '数列递推', module: '数列', level: 4, note: '构造等差/等比，累加、累乘。', formula: '', prereq: ['shulie', 'dengcha', 'dengbi'] },
    { id: 'shuxue_guina', name: '数学归纳法', module: '数列', level: 5, note: '归纳奠基 + 归纳递推，证明与正整数有关的命题。', formula: '', prereq: ['shulie', 'jishu'] },
    { id: 'shulie_zonghe', name: '数列综合', module: '数列', level: 5, note: '数列与不等式、函数、解析几何的综合。', formula: '', prereq: ['shulie_qiuhe', 'shulie_ditui', 'jiben_bdengshi'] },

    /* ---------- 平面向量 ---------- */
    { id: 'xiangliang', name: '平面向量的概念', module: '平面向量', level: 2, note: '向量、模、方向、零向量、单位向量、共线向量。', formula: '|a|', prereq: ['shiyu'] },
    { id: 'xiangliang_yunsuan', name: '平面向量的运算', module: '平面向量', level: 3, note: '加法（三角形/平行四边形）、减法、数乘。', formula: 'a+b，λa', prereq: ['xiangliang'] },
    { id: 'xiangliang_jiben', name: '平面向量基本定理及坐标表示', module: '平面向量', level: 4, note: '基底表示、坐标运算、共线条件。', formula: 'a=(x,y)，a∥b ⇔ x₁y₂=x₂y₁', prereq: ['xiangliang_yunsuan'] },
    { id: 'shuliangji', name: '平面向量的数量积', module: '平面向量', level: 4, note: '夹角、投影、垂直条件。', formula: 'a·b=|a||b|cosθ', prereq: ['xiangliang_yunsuan'] },
    { id: 'xiangliang_yingyong', name: '平面向量的应用', module: '平面向量', level: 5, note: '几何证明、物理中的力/速度合成。', formula: '', prereq: ['shuliangji', 'zhengxian_yuxian'] },
    { id: 'xiangliang_zonghe', name: '向量综合', module: '平面向量', level: 5, note: '向量与三角、解析几何的综合。', formula: '', prereq: ['xiangliang_jiben', 'xiangliang_yingyong'] },

    /* ---------- 解析几何 ---------- */
    { id: 'zhixian_qingxie', name: '直线的倾斜角与斜率', module: '解析几何', level: 3, note: '倾斜角范围、斜率公式、斜率与方向向量。', formula: 'k=tanα=(y₂−y₁)/(x₂−x₁)', prereq: ['shiyu', 'fangcheng'] },
    { id: 'zhixian_fangcheng', name: '直线的方程', module: '解析几何', level: 4, note: '点斜式、斜截式、两点式、一般式。', formula: 'Ax+By+C=0', prereq: ['zhixian_qingxie'] },
    { id: 'liangzhixian', name: '两条直线的位置关系', module: '解析几何', level: 4, note: '平行、垂直、交点、点到直线距离。', formula: 'k₁k₂=−1 垂直', prereq: ['zhixian_fangcheng'] },
    { id: 'yuan_fangcheng', name: '圆的方程', module: '解析几何', level: 4, note: '标准式与一般式，圆心、半径。', formula: '(x−a)²+(y−b)²=r²', prereq: ['zhixian_fangcheng'] },
    { id: 'quxian_fangcheng', name: '曲线与方程', module: '解析几何', level: 4, note: '轨迹方程的求法：直接法、定义法、代入法。', formula: '', prereq: ['zhixian_fangcheng'] },
    { id: 'zhiyuan_weizhi', name: '直线与圆的位置关系', module: '解析几何', level: 5, note: '圆心距与半径比较，或联立判别式。', formula: 'd=|Ax₀+By₀+C|/√(A²+B²)', prereq: ['yuan_fangcheng', 'liangzhixian'] },
    { id: 'tuoyuan', name: '椭圆', module: '解析几何', level: 5, note: '定义、标准方程、焦点、离心率。', formula: 'x²/a²+y²/b²=1（a>b>0）', prereq: ['yuan_fangcheng', 'zhixian_fangcheng'] },
    { id: 'shuangquxian', name: '双曲线', module: '解析几何', level: 5, note: '定义、标准方程、渐近线、离心率。', formula: 'x²/a²−y²/b²=1', prereq: ['tuoyuan'] },
    { id: 'paowuxian', name: '抛物线', module: '解析几何', level: 5, note: '定义、标准方程、焦点与准线。', formula: 'y²=2px', prereq: ['tuoyuan'] },
    { id: 'jiexi_zonghe', name: '解析几何综合', module: '解析几何', level: 6, note: '直线与圆锥曲线、弦长、面积、定点定值。', formula: '', prereq: ['tuoyuan', 'shuangquxian', 'paowuxian', 'zhiyuan_weizhi'] },

    /* ---------- 立体几何 ---------- */
    { id: 'liti_jiben', name: '基本立体图形', module: '立体几何', level: 2, note: '棱柱、棱锥、棱台、圆柱、圆锥、圆台、球。', formula: '', prereq: ['shiyu'] },
    { id: 'liti_sanxitu', name: '三视图与直观图', module: '立体几何', level: 3, note: '三视图还原、斜二测画法。', formula: '', prereq: ['liti_jiben'] },
    { id: 'liti_biaomian', name: '表面积与体积', module: '立体几何', level: 3, note: '柱锥台球的表面积与体积公式。', formula: 'V柱=Sh；V锥=⅓Sh', prereq: ['liti_jiben'] },
    { id: 'liti_pingxing', name: '空间点线面位置关系与平行', module: '立体几何', level: 4, note: '线面平行、面面平行的判定与性质。', formula: '', prereq: ['liti_jiben'] },
    { id: 'liti_chuizhi', name: '空间垂直', module: '立体几何', level: 4, note: '线面垂直、面面垂直的判定与性质。', formula: '', prereq: ['liti_pingxing'] },
    { id: 'kongjian_xiangliang', name: '空间向量', module: '立体几何', level: 5, note: '空间直角坐标系、法向量、用向量证平行/垂直。', formula: 'n·a=0', prereq: ['xiangliang_jiben', 'liti_chuizhi'] },
    { id: 'kongjian_jiaodu', name: '空间角与距离', module: '立体几何', level: 5, note: '线线角、线面角、二面角、点面距。', formula: 'cosθ=|a·b|/(|a||b|)', prereq: ['kongjian_xiangliang'] },
    { id: 'liti_zonghe', name: '立体几何综合', module: '立体几何', level: 6, note: '平行/垂直证明 + 空间角 + 体积。', formula: '', prereq: ['liti_biaomian', 'kongjian_jiaodu', 'liti_chuizhi'] },

    /* ---------- 导数 ---------- */
    { id: 'daoshu', name: '导数的概念', module: '导数', level: 3, note: '瞬时变化率、切线斜率、导函数。', formula: 'f′(x)=lim(Δy/Δx)', prereq: ['hanshu', 'dandiao'] },
    { id: 'daoshu_yunsuan', name: '导数的运算', module: '导数', level: 4, note: '基本初等函数导数、四则运算、复合函数。', formula: '(x^n)′=nx^(n−1)', prereq: ['daoshu'] },
    { id: 'daoshu_dandiao', name: '导数与单调性', module: '导数', level: 4, note: 'f′>0 增、f′<0 减；含参讨论。', formula: '', prereq: ['daoshu_yunsuan', 'dandiao'] },
    { id: 'daoshu_jizhi', name: '极值与最值', module: '导数', level: 5, note: '极值点判定、闭区间最值、恒成立。', formula: '', prereq: ['daoshu_dandiao'] },
    { id: 'daoshu_budengshi', name: '导数与不等式', module: '导数', level: 6, note: '构造函数证明不等式、放缩。', formula: '', prereq: ['daoshu_jizhi', 'jiben_bdengshi'] },
    { id: 'daoshu_zonghe', name: '导数综合', module: '导数', level: 7, note: '导数 + 不等式 + 数列/解析几何的压轴综合。', formula: '', prereq: ['daoshu_jizhi', 'budengshi_zonghe'] },

    /* ---------- 概率统计 ---------- */
    { id: 'jishu', name: '计数原理', module: '概率统计', level: 2, note: '分类加法、分步乘法计数原理。', formula: '', prereq: ['shiyu'] },
    { id: 'pailie', name: '排列与组合', module: '概率统计', level: 3, note: '排列数、组合数、相邻/不相邻/分组问题。', formula: 'C(n,m)=n!/(m!(n−m)!)', prereq: ['jishu'] },
    { id: 'erxiangshi', name: '二项式定理', module: '概率统计', level: 4, note: '通项、二项式系数、赋值法。', formula: '(a+b)^n=ΣC(n,k)a^(n−k)b^k', prereq: ['pailie'] },
    { id: 'suiji', name: '随机事件与概率', module: '概率统计', level: 2, note: '事件关系、互斥、对立、概率基本性质。', formula: 'P(A∪B)=P(A)+P(B)−P(AB)', prereq: ['shiyu'] },
    { id: 'gudian', name: '古典概型', module: '概率统计', level: 3, note: '等可能样本空间，数清基本事件。', formula: 'P(A)=m/n', prereq: ['suiji', 'pailie'] },
    { id: 'tiaojian', name: '条件概率', module: '概率统计', level: 4, note: '条件概率、乘法公式、全概率公式。', formula: 'P(B|A)=P(AB)/P(A)', prereq: ['gudian'] },
    { id: 'fenbu', name: '离散型随机变量及其分布列', module: '概率统计', level: 5, note: '分布列、期望、方差。', formula: 'E(X)=Σxᵢpᵢ', prereq: ['tiaojian', 'pailie'] },
    { id: 'erxiang_fenbu', name: '二项分布与超几何分布', module: '概率统计', level: 6, note: 'n 次独立重复试验、不放回抽样。', formula: 'X~B(n,p)', prereq: ['fenbu', 'erxiangshi'] },
    { id: 'zhengtaifenbu', name: '正态分布', module: '概率统计', level: 6, note: '对称性、3σ 原则、标准正态。', formula: 'X~N(μ,σ²)', prereq: ['fenbu'] },
    { id: 'chouyang', name: '随机抽样', module: '概率统计', level: 2, note: '简单随机抽样、分层抽样、系统抽样。', formula: '', prereq: ['shiyu'] },
    { id: 'yangben', name: '用样本估计总体', module: '概率统计', level: 3, note: '频率分布直方图、平均数、方差。', formula: 'x̄=(x₁+…+xₙ)/n', prereq: ['chouyang'] },
    { id: 'huigui', name: '成对数据的统计相关性', module: '概率统计', level: 4, note: '散点图、相关系数、正/负相关。', formula: 'r=Σ(xᵢ−x̄)(yᵢ−ȳ)/√(…)', prereq: ['yangben'] },
    { id: 'huigui_fangcheng', name: '一元线性回归', module: '概率统计', level: 5, note: '最小二乘、经验回归方程、预测。', formula: 'ŷ=b̂x+â', prereq: ['huigui'] },
    { id: 'dulixing', name: '列联表与独立性检验', module: '概率统计', level: 5, note: '2×2 列联表、χ² 检验、判断相关性。', formula: 'χ²=n(ad−bc)²/((a+b)(c+d)(a+c)(b+d))', prereq: ['huigui', 'yangben'] },
    { id: 'gailv_zonghe', name: '概率统计综合', module: '概率统计', level: 6, note: '分布列 + 期望 + 统计案例的综合题。', formula: '', prereq: ['erxiang_fenbu', 'zhengtaifenbu', 'dulixing'] },

    /* ---------- 复数与算法 ---------- */
    { id: 'fushu', name: '复数的概念', module: '复数与算法', level: 2, note: '实部、虚部、纯虚数、共轭复数、复数相等。', formula: 'z=a+bi', prereq: ['shiyu'] },
    { id: 'fushu_yunsuan', name: '复数的四则运算', module: '复数与算法', level: 3, note: '加减乘除、共轭复数、i²=−1。', formula: '(a+bi)(c+di)=(ac−bd)+(ad+bc)i', prereq: ['fushu'] },
    { id: 'fushu_jihe', name: '复数的几何意义', module: '复数与算法', level: 4, note: '复平面、模、共轭的几何意义。', formula: '|z|=√(a²+b²)', prereq: ['fushu_yunsuan'] },
    { id: 'fushu_sanjiao', name: '复数的三角表示', module: '复数与算法', level: 4, note: '三角形式、乘除的几何意义（选学）。', formula: 'z=r(cosθ+isinθ)', prereq: ['fushu_yunsuan'] },
    { id: 'suanfa', name: '算法初步', module: '复数与算法', level: 2, note: '顺序、条件、循环三种结构。', formula: '', prereq: ['shiyu'] },
    { id: 'chengxu', name: '程序框图', module: '复数与算法', level: 3, note: '看懂框图、补全条件、计算输出。', formula: '', prereq: ['suanfa'] },
    { id: 'suanfa_anli', name: '算法案例', module: '复数与算法', level: 4, note: '辗转相除法、更相减损术、秦九韶算法。', formula: '', prereq: ['chengxu'] },
    { id: 'shuxue_jianmo', name: '数学建模', module: '综合', level: 3, note: '把实际问题抽象成函数/方程/概率模型。', formula: '', prereq: ['hanshu', 'fangcheng'] },
    { id: 'chunkao_zonghe', name: '春考综合', module: '综合', level: 8, note: '整卷综合：函数、三角、数列、向量、解析、立体、导数、概率。', formula: '', prereq: ['hanshu_zonghe', 'sanjiao_zonghe', 'shulie_zonghe', 'xiangliang_zonghe', 'jiexi_zonghe', 'liti_zonghe', 'daoshu_zonghe', 'gailv_zonghe'] },
  ],

  /* 相关但非必修（虚线）：不参与拓扑，只做"顺便看看" */
  related: [
    ['sanjiao_tuxiang', 'xiangliang_yunsuan', '三角函数与向量在几何题里经常互相转化'],
    ['daoshu_dandiao', 'hanshu_tuxiang', '导数判断单调性，最终要回到图象'],
    ['jiexi_zonghe', 'xiangliang_zonghe', '解析几何与向量综合是常见压轴'],
    ['gailv_zonghe', 'shulie_zonghe', '数列与概率的跨模块综合'],
  ],
};
