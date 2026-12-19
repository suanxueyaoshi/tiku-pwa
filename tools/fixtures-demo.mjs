// 测试夹具：只给 tools/ 下测试用，不进入 PWA 构建或 dist。
export const DEMO_ACCOUNTS = [
  { role: 'admin', name: '管理员', account: '13800000000', password: 'admin12345' },
  { role: 'teacher', name: '张老师', account: '13800000001', password: 'zhang12345' },
  { role: 'teacher', name: '李老师', account: '13800000002', password: 'li12345678' },
];

export async function seedDemo(auth) {
  if ((await auth.countUsers()) > 0) return { seeded: false };
  for (const a of DEMO_ACCOUNTS) {
    await auth.createUser({ role: a.role, name: a.name, account: a.account, password: a.password, mustChangePassword: false });
  }
  return { seeded: true };
}
