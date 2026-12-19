-- 提库云同步测试版：最小表结构
-- 目标：老师/学生、班级口令、题目同步、冲突、文件、在线人数、备份

create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  role text not null check (role in ('teacher','student','admin')),
  name text not null,
  username text unique,
  password_hash text,
  created_at timestamptz not null default now(),
  disabled boolean not null default false
);

create table if not exists classes (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references users(id),
  name text not null,
  code_hash text not null,
  code_hint text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists class_members (
  class_id uuid not null references classes(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  role text not null check (role in ('teacher','student')),
  joined_at timestamptz not null default now(),
  primary key (class_id, user_id)
);

-- 题目：payload 存完整 JSON，服务端只做同步与冲突，不解析业务字段
create table if not exists questions (
  id text primary key,
  owner_id uuid not null references users(id),
  class_id uuid references classes(id),
  subject text not null default 'math',
  rev integer not null default 1,
  updated_at timestamptz not null default now(),
  deleted boolean not null default false,
  payload jsonb not null default '{}'::jsonb
);

create table if not exists sync_changes (
  seq bigserial primary key,
  user_id uuid not null references users(id),
  entity text not null,
  entity_id text not null,
  rev integer not null,
  op text not null check (op in ('upsert','delete')),
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists sync_changes_user_seq on sync_changes(user_id, seq);

create table if not exists files (
  id text primary key,
  owner_id uuid not null references users(id),
  class_id uuid references classes(id),
  name text not null,
  size bigint not null,
  mime text not null,
  storage_key text not null,
  status text not null default 'pending' check (status in ('pending','uploading','ready','failed')),
  created_at timestamptz not null default now()
);

create table if not exists presence (
  user_id uuid not null references users(id) on delete cascade,
  device_id text not null,
  role text not null,
  last_seen timestamptz not null default now(),
  primary key (user_id, device_id)
);

create table if not exists backups (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  storage_key text not null,
  size bigint not null default 0,
  status text not null default 'ready'
);

-- 用户私有 KV（试题篮等 UI 状态）：按用户 + key 隔离，rev 乐观锁。
create table if not exists user_settings (
  user_id uuid not null references users(id) on delete cascade,
  key text not null,
  payload jsonb not null default '{}'::jsonb,
  rev integer not null default 1,
  updated_at timestamptz not null default now(),
  primary key (user_id, key)
);
