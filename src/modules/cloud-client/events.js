// 云端会话状态信号：cloud-client 集中广播，shell 收到后更新顶栏并给出重登入口。
// 单独成文件，避免 cloud-client 与 shell 之间产生循环依赖。
export const CLOUD_AUTH_EXPIRED = 'tiku:cloud-auth-expired';
export const CLOUD_AUTH_RESTORED = 'tiku:cloud-auth-restored';
