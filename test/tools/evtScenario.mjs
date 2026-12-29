import path from 'path'
import { importSrc } from './srcDir.mjs'
import { mkStubInst, DataTypes } from './stubInst.mjs'


//evtScenario, 監聽函數出錯之情境(於子行程執行, 供計數未處理之拒絕; 以替身取代Jet, 不啟動執行檔; 不帶.test.中綴)
//最後一行為RESULT加JSON: { cases: [{ name, r, base, got, logs }], nUnhandled, outs }
//cases之各項: r為該操作之結果與送出之語句, base為沒有監聽函數時者, got為各監聽函數所得之引數, logs為診斷輸出(funLog)


let nUnhandled = 0
process.on('unhandledRejection', () => {
    nUnhandled++
})

let wo = (await importSrc('WOrmMdb.mjs')).default
let attrs = { id: DataTypes.STRING, name: DataTypes.STRING }
let logs = []
let mk = (ex) => wo({ url: 'mdb://:', cl: 'users', funLog: (lb, safe, detail) => logs.push([lb, safe, detail && detail.message]), ...ex })
let settle = (pm) => pm.then((v) => ({ v })).catch((err) => ({ err: String((err && err.message) || err) }))
let turn = () => new Promise((resolve) => setImmediate(resolve))

//替身: 已有a; 新增q者失敗
let mkInst = () => mkStubInst(attrs, (c) => {
    if (/'q'/.test(c.sql)) {
        return { ok: false, error: 'disk full' }
    }
    return c.type === 'query' ? { ok: true, rows: /'n\d'/.test(c.sql) ? [] : [{ id: 'a', name: 'x' }] } : { ok: true, n: 1 }
})

//OPS, [名稱, 事件, 事件之操作別, 執行]
let OPS = [
    ['insert', 'change', 'insert', (w, o) => w.insert([{ id: 'n1' }, { id: 'n2' }], o)],
    ['insertBulk', 'change', 'insertBulk', (w, o) => w.insertBulk([{ id: 'n1' }], o)],
    ['save', 'change', 'save', (w, o) => w.save([{ id: 'a', name: 'y' }], o)],
    ['save之新增', 'change', 'insert', (w, o) => w.save([{ id: 'n1' }, { id: 'n2' }], o)],
    ['del', 'change', 'del', (w, o) => w.del([{ id: 'a' }], o)],
    ['delAll', 'change', 'delAll', (w, o) => w.delAll({}, o)],
    ['select之整批錯誤', 'error', 'select', (w, o) => w.select({ $where: 1 }, o)],
    ['selectByPk之整批錯誤', 'error', 'selectByPk', (w, o) => w.selectByPk('q', o)],
    ['insert之整批錯誤', 'error', 'insert', (w, o) => w.insert([{ id: 'n1' }, { id: 'q' }], o)],
    ['insertBulk之整批錯誤', 'error', 'insertBulk', (w, o) => w.insertBulk([{ id: 'q' }], o)],
    ['save之逐筆錯誤', 'error', 'save', (w, o) => w.save([{ id: {} }, { id: 'n1' }, { id: [] }], o)],
    ['del之逐筆錯誤', 'error', 'del', (w, o) => w.del([{}, { id: 'a' }, { id: null }], o)],
    ['delAll之整批錯誤', 'error', 'delAll', (w, o) => w.delAll({ $where: 1 }, o)],
    ['createStorage之整批錯誤', 'error', 'createStorage', () => mkStorage()],
]
let mkStorage = null

//KINDS, 監聽函數之種類: 依序登記之各函數
let sync = () => {
    throw new Error('sync boom')
}
let rej = async () => {
    throw new Error('async boom')
}
let ok = () => 'fine'
let KINDS = {
    '一個, 同步拋錯': [['on', sync]],
    '一個, async拒絕': [['on', rej]],
    '第一個同步拋錯, 第二個照收': [['on', sync], ['on', ok]],
    '第一個async拒絕, 第二個同步拋錯, 第三個照收': [['on', rej], ['on', sync], ['on', ok]],
    'once同步拋錯, once async拒絕, once照收': [['once', sync], ['once', rej], ['once', ok]],
}

let cases = []
for (let [op, ev, mode, fn] of OPS) {
    for (let useStable of [true, false]) {
        let run = async (listeners) => {
            //createStorage之失敗: 資料庫檔為資料夾
            let w = mk({ useStable, ...(mode === 'createStorage' ? { storage: path.resolve('./test') } : {}) })
            mkStorage = () => w.createStorage()
            let got = listeners.map(() => [])
            listeners.forEach(([how, f], i) => {
                w[how](ev, (...a) => {
                    if (a[0] === mode) {
                        got[i].push(JSON.parse(JSON.stringify(a)))
                    }
                    return f(...a)
                })
            })
            logs = []
            let { inst, cmds } = mkInst()
            let r = await settle(fn(w, { instance: inst }))
            await turn()
            await turn()
            return { r, sqls: cmds.map((c) => c.sql), got, logs: logs.filter((v) => /handler threw/.test(v[0])) }
        }

        let base = await run([])
        for (let [kind, listeners] of Object.entries(KINDS)) {
            let o = await run(listeners)
            cases.push({ name: `${op}(useStable為${useStable}), ${kind}`, ev, mode, kinds: listeners.map(([how, f]) => [how, f === ok ? 'ok' : 'bad']), base: { r: base.r, sqls: base.sqls }, r: { r: o.r, sqls: o.sqls }, got: o.got, logs: o.logs, baseLogs: base.logs })
        }
    }
}

//console之去向與文字: 不給funLog時之預設輸出
let old = { log: console.log, error: console.error, warn: console.warn }
let outs = []
for (let k of Object.keys(old)) {
    console[k] = (...a) => outs.push([k, ...a])
}
for (let [ev, fn] of [['change', (w, o) => w.insert({ id: 'n1' }, o)], ['error', (w, o) => w.select({ $where: 1 }, o)]]) {
    for (let f of [sync, rej]) {
        let w = mk({ funLog: undefined })
        w.on(ev, f)
        await settle(fn(w, { instance: mkInst().inst }))
        await turn()
    }
}
Object.assign(console, old)

await turn()
console.log(`RESULT ${JSON.stringify({ cases, nUnhandled, outs })}`)
