// 测试夹具：只给 tools/ 下测试用，不进入 PWA 构建或 dist。
export const DEMO_ACCOUNTS = [
  { role: 'admin', name: '管理员', account: '13800000000', password: 'admin12345' },
  { role: 'teacher', name: '张老师', account: '13800000001', password: 'zhang12345' },
  { role: 'teacher', name: '李老师', account: '13800000002', password: 'li12345678' },
];

export async function seedDemo(auth) {
  if ((await auth.countUsers()) > 0) return { seeded: false };
  const [admin, ...teachers] = DEMO_ACCOUNTS;
  await auth.bootstrapAdmin({
    name: admin.name, account: admin.account, password: admin.password,
  });
  await auth.loginTeacher({ account: admin.account, password: admin.password });
  for (const a of teachers) {
    await auth.createUser({
      role: a.role, name: a.name, account: a.account,
      password: a.password, mustChangePassword: false,
    });
  }
  await auth.logout();
  return { seeded: true };
}

/** 测试里切到演示账号：必须走真实 auth 登录，不能再直接伪造 data.setActor。 */
export const DEMO_LOGIN = {
  admin: { account: '13800000000', password: 'admin12345' },
  zhang: { account: '13800000001', password: 'zhang12345' },
  li: { account: '13800000002', password: 'li12345678' },
};

export async function loginDemo(auth, who) {
  await auth.logout().catch(() => {});
  const cred = DEMO_LOGIN[who];
  if (!cred) throw new Error('未知演示账号: ' + who);
  return auth.loginTeacher(cred);
}
