// 数据仓库入口：创建默认数据层实例，并把不可伪造的内部端口直接交给受控模块。
// 端口在数据模块求值期间一次性绑定；不存在公开的注册/领取入口，普通模块无法抢先注册。
import { createDataLayer, STORES as LAYER_STORES } from './layer.js';
import { bindAuthTrust } from '../auth/index.js';
import { bindMappingTrust } from '../class/mapping.js';
import { bindAccountTrust } from '../account/index.js';

export const id = 'data';
export const label = '数据仓库';
export const batch = 1;
export const STORES = LAYER_STORES;

const AUTH_PORT = Object.freeze(Object.create(null));
const MAPPING_PORT = Object.freeze(Object.create(null));
const ACCOUNT_PORT = Object.freeze(Object.create(null));

const layer = createDataLayer({
  authPort: AUTH_PORT,
  mappingPort: MAPPING_PORT,
  accountPort: ACCOUNT_PORT,
});

// 这些是模块初始化期的单向交付：接收方只能接收一次，且模块求值早于任何业务调用。
bindAuthTrust(AUTH_PORT);
bindMappingTrust(MAPPING_PORT);
bindAccountTrust(ACCOUNT_PORT);

export const setActor = (capability, next) => layer.setActor(capability, next);
export const getActor = () => layer.getActor();
export const open = (opts = {}) => layer.open(opts);
export const setAdminOverride = (capability, on) => layer.setAdminOverride(capability, on);
export const getAdminOverride = (capability) => layer.getAdminOverride(capability);
export const clearAdminOverride = () => layer.clearAdminOverride();

export const get = (table, id_) => layer.get(table, id_);
export const list = (table, q = {}) => layer.list(table, q);
export const count = (table, q = {}) => layer.count(table, q);
export const countRows = (table) => layer.countRows(table);
export const getMany = (table, ids = []) => layer.getMany(table, ids);
export const byIndex = (table, name, value, limit = 10000) => layer.byIndex(table, name, value, limit);
export const scan = (table, opts = {}) => layer.scan(table, opts);
export const put = (table, obj) => layer.put(table, obj);
export const indexSearchDoc = (doc) => layer.indexSearchDoc(doc);
export const removeSearchIndex = (questionId) => layer.removeSearchIndex(questionId);
export const remove = (table, id_) => layer.remove(table, id_);
export const restore = (table, id_) => layer.restore(table, id_);
export const trash = (table) => layer.trash(table);
export const transferOwner = (table, fromId, toId) => layer.transferOwner(table, fromId, toId);
export const accountUpdateUser = (capability, id_, patch) => layer.accountUpdateUser(capability, id_, patch);
export const accountRemoveUser = (capability, id_) => layer.accountRemoveUser(capability, id_);
export const accountTransferOwner = (capability, fromId, toId, tables, includeClasses) => layer.accountTransferOwner(capability, fromId, toId, tables, includeClasses);
export const tx = (fn) => layer.tx(fn);
export const requestPersistence = () => layer.requestPersistence();
export const persistenceStatus = () => layer.persistenceStatus();
export const storageInfo = () => layer.storageInfo();
export const describe = () => layer.describe();
export const setSyncedRev = (table, id_, rev) => layer.setSyncedRev(table, id_, rev);
export const hardPut = (table, row) => layer.hardPut(table, row);
export const restorePut = (table, row) => layer.restorePut(table, row);
export const restoreTablesAtomic = (tables) => layer.restoreTablesAtomic(tables);
export const syncApplyEntity = (table, row) => layer.syncApplyEntity(table, row);
export const syncApplyQuestionDelete = (row) => layer.syncApplyQuestionDelete(row);
export const applyClassSync = (row) => layer.applyClassSync(row);
export const applySyncRow = (table, row) => layer.applySyncRow(table, row);
export const resolveClassByJoinCode = (code, capability) => layer.resolveClassByJoinCode(code, capability);

export const getSessionSetting = (capability) => layer.getSessionSetting(capability);
export const saveSessionSetting = (capability, session) => layer.saveSessionSetting(capability, session);
export const clearSessionSetting = (capability) => layer.clearSessionSetting(capability);
export const readClassIdMapSetting = (capability) => layer.readClassIdMapSetting(capability);
export const writeClassIdMapSetting = (map, capability) => layer.writeClassIdMapSetting(map, capability);

export const countUsers = () => layer.countUsers();
export const getUserAuth = (id_, capability) => layer.getUserAuth(id_, capability);
export const findUserAuthByAccount = (account, capability) => layer.findUserAuthByAccount(account, capability);
export const updateUserCredentials = (id_, patch = {}, capability) => layer.updateUserCredentials(id_, patch, capability);
export const resetUserLoginState = (id_, capability) => layer.resetUserLoginState(id_, capability);
export const createUserRow = (...args) => layer.createUserRow(...args);
export const createAdminUserRecord = (capability, row) => layer.createAdminUserRecord(capability, row);
export const bootstrapFirstAdminRecord = (capability, row) => layer.bootstrapFirstAdminRecord(capability, row);
export const joinStudentByCode = (capability, input) => layer.joinStudentByCode(capability, input);
export const updateStudentClass = (studentId, classId) => layer.updateStudentClass(studentId, classId);
export const removeStudentClass = (studentId, classId) => layer.removeStudentClass(studentId, classId);
export const moveStudentClass = (studentId, fromClassId, toClassId) => layer.moveStudentClass(studentId, fromClassId, toClassId);
export const exportRowsRaw = (table, opts) => layer.exportRowsRaw(table, opts);
export const userNames = () => layer.userNames();
export const hardDelete = (table, id_) => layer.hardDelete(table, id_);

export const syncApplyQuestion = (row) => layer.syncApplyQuestion(row);
