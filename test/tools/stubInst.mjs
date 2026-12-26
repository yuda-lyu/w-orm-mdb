import Sequelize from 'sequelize'


//以替身取代Jet之實例(供以option.instance傳入), 令不需真實Jet之行為(欄名含.、訊息、事件、選項等)可確定性地驗證, 亦不需啟動執行檔


/**
 * 建立替身實例
 *
 * @param {Object} attrs 輸入欄位定義物件，值為sequelize之DataTypes或{type}
 * @param {Function} fun 輸入函數，依(cmd)回傳該指令之結果；query為{ok,rows}、execute為{ok,n}，失敗者為{ok:false,errorCode,error}
 * @param {String} [cl='users'] 輸入資料表名稱
 * @returns {Object} 回傳{inst,cmds}，cmds為依序送出之全部指令
 */
function mkStubInst(attrs, fun, cl = 'users') {
    let cmds = []
    let rawAttributes = {}
    for (let [k, v] of Object.entries(attrs)) {
        let at = typeof v === 'object' && v !== null && v.type !== undefined && v.key === undefined ? v : { type: v }
        let Tp = at.type
        rawAttributes[k] = { field: k, fieldName: k, ...at, type: typeof Tp === 'function' ? new Tp() : Tp }
    }
    let run = async (cs, opt = {}) => {
        let results = []
        for (let c of cs) {
            cmds.push({ ...c, tx: opt.useTransaction === true })
            let rr = await fun(c)
            results.push(rr)
            if (!rr.ok && (opt.useTransaction || c.stopOnError !== false)) {
                break
            }
        }
        let bad = results.find((v) => !v.ok)
        return { ok: bad === undefined, stopped: false, rolledBack: bad !== undefined && opt.useTransaction === true, openFailed: false, error: bad === undefined ? null : bad.error, results }
    }
    let one = async (type, sql) => {
        let r = await run([{ type, sql }])
        return r.ok ? r.results[0] : Promise.reject(r.error)
    }
    return {
        inst: {
            mds: { [cl]: { rawAttributes } },
            jet: {
                run,
                query: async (sql) => (await one('query', sql)).rows,
                execute: (sql) => one('execute', sql),
            },
            err: null,
            close: async () => {},
        },
        cmds,
    }
}


let DataTypes = Sequelize.DataTypes


export { mkStubInst, DataTypes }
