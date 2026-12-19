// 版本形态开关：同一份源码，构建出两种界面。
//   cloud（线上版，默认）：云同步、班级/作业/学情、云端 AI 全都在
//   lite （单机离线版）：  功能入口全保留；本地功能直接可用，云/AI/社区显示“需要联网/需要配置”
//   两版不是砍功能，而是联网能力是否已由平台接好。
//
// 开发时（npm run dev）恒为 cloud，方便调试全部功能；
// 只有 `npm run build:lite` 会在打包产物里把下面这一行改成 'lite'。
export const EDITION = 'cloud';
export const IS_LITE = EDITION === 'lite';

/** 单机离线版不提供的屏幕：账号登录 / 云同步 / 班级作业学情 / 云端 AI */
// 真正必须联网的入口：单机版也保留页面，只由页面显示“需要联网”。
// 不要再把 classes/assignment/analytics/drill/AI 从单机版删掉。
export const CLOUD_ONLY_SCREENS = new Set(['cloud', 'sync', 'community']);
