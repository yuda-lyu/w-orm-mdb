import delay from 'wsemi/src/delay.mjs'
import { CODE_LOCKED } from './jet.mjs'


//寫入遇他方鎖定時之等候與重做(R-LOCK-01), insert、insertBulk、save、del、delAll之全部寫入皆經此
//
//他方以交易寫入期間持有鎖定, 本方之寫入語句由引擎自行等待約2至5秒後以CODE_LOCKED回報(已實測; 讀取不受影響);
//該語句確未生效(多列之DELETE亦為整句未生效, 已實測), 於交易內者則整批回滾, 故等候後重做不會重複寫入。
//只重做確知未生效者: 逾時、結果檔讀不到等由run以reject交出者結果不明, 不重做
//等候上限所限者為等候時間: 最後一次嘗試於上限到時開始, 其後即使仍遇鎖定亦不再等候; 系統忙碌時可能略晚


//兩次嘗試之間隔: 由msWaitMin起逐次加倍, 至msWaitMax為止
const msWaitMin = 100
const msWaitMax = 3000


/**
 * 產生一次操作所用之等候函數，自該次操作第一次等候起累計，至上限為止
 *
 * 註: 不用wsemi之pmRetry：其上限為嘗試次數，一次呼叫只計自己之各次嘗試；此處以累計時間為上限，且一次操作內之多次往返(多筆insert之再試、save之各回合)須共用同一累計時間
 *
 * @param {Integer} msLimit 輸入累計等候時間之上限毫秒整數
 * @returns {Function} 回傳函數，呼叫時等候一次並resolve回傳true，已達上限者不等候而回傳false
 */
function genLockWait(msLimit) {
    let tEnd = null
    let ms = msWaitMin
    return async () => {
        let t = performance.now()
        if (tEnd === null) {
            tEnd = t + msLimit
        }
        if (t >= tEnd) {
            return false
        }
        await delay(Math.min(ms, Math.ceil(tEnd - t))) //不超過剩餘時間, 令最後一次嘗試始於上限到時
        ms = Math.min(ms * 2, msWaitMax)
        return true
    }
}


/**
 * 判斷是否為整批性失敗：連線開啟失敗，或執行檔整批失敗而沒有任何逐筆結果；此類失敗不屬於任何一筆，須整批reject
 *
 * @param {Object} r 輸入jet.run之結果
 * @returns {Boolean} 回傳是否為整批性失敗布林值
 */
function isBatchFailed(r) {
    return r.openFailed === true || (!r.ok && r.results.length === 0)
}


/**
 * 判斷單一指令是否因他方鎖定而未生效
 *
 * @ignore
 */
function isLocked(rr) {
    return !rr.ok && rr.errorCode === CODE_LOCKED
}


/**
 * 執行寫入指令，遇他方鎖定者等候後重做，只重做未生效者
 *
 * 註: 交易以整批回滾判定而整批重做；未確知已回滾者不重做。非交易者各指令彼此獨立，只重做因鎖定而失敗之指令，其餘指令之結果不變
 * 註: 非交易而給予keys者，同鍵之指令依輸入順序生效：其後尚有同鍵者之指令改以stopOnError為true送出，失敗時執行檔即停止，故其後之同鍵者不會先於較前者之重做而生效；
 * 停止時尚未執行之指令，於較前者因鎖定而失敗時隨其重做，因其他原因失敗時不等候而接續執行。沒有同鍵者之指令原樣送出
 * 註: 等候達上限後以最後一次之結果回傳(尚未執行之指令仍執行一次)，形狀與錯誤文字同jet.run
 *
 * @param {Function} run 輸入jet.run
 * @param {Array} cmds 輸入指令陣列，非交易而多於一個時各指令之stopOnError須為false
 * @param {Object} opt 輸入jet.run之設定物件
 * @param {Function} wait 輸入等候函數，取自genLockWait，同一次操作共用一個
 * @param {Array} [keys=[]] 輸入各指令之鍵陣列，與cmds對位，鍵相同者須依序生效，預設[]代表各指令皆無同鍵者
 * @param {Function} [isNext=()=>false] 輸入判斷函數，傳入單一指令之結果與其索引，回傳該指令是否將由呼叫端另行重做，是者其後同鍵而未生效之指令不再送出，結果為null，預設皆不是
 * @returns {Promise} 回傳Promise，resolve回傳與jet.run同形狀之結果，results與cmds對位
 */
async function runLocked(run, cmds, opt, wait, keys = [], isNext = () => false) {

    //交易, 首錯即停故末筆結果即失敗者
    if (opt.useTransaction) {
        let r = await run(cmds, opt)
        while (r.rolledBack === true && r.results.length > 0 && isLocked(r.results[r.results.length - 1]) && await wait()) {
            r = await run(cmds, opt)
        }
        return r
    }

    //kLasts, 各鍵最後一次出現之索引; stops, 其後尚有同鍵者改為失敗即停之指令
    let kLasts = new Map(keys.map((key, k) => {
        return [key, k]
    }))
    let stops = cmds.map((c, k) => {
        return kLasts.get(keys[k]) > k ? { ...c, stopOnError: true } : c
    })

    //results, 逐筆結果, 尚未執行者為null; ks, 待執行之索引
    let results = cmds.map(() => {
        return null
    })
    let ks = [...cmds.keys()]
    let r = null
    let isEnd = false
    while (ks.length > 0) {

        //run, 等候上限已到者不再重做, 故不須停止
        r = await run(ks.map((k) => {
            return isEnd ? cmds[k] : stops[k]
        }), opt)

        //check, 整批性失敗者以其原因整批reject
        if (isBatchFailed(r)) {
            return r
        }

        //results, 放回原位, 首錯即停者只有前段之結果
        r.results.forEach((rr, j) => {
            results[ks[j]] = rr
        })

        //ks, 取遇鎖定者與尚未執行者, 惟同鍵之較前者將由呼叫端另行重做者不再送出
        let hsNext = new Set()
        ks = ks.filter((k) => {
            let rr = results[k]
            if (rr !== null && !isLocked(rr)) {
                if (isNext(rr, k)) {
                    hsNext.add(keys[k])
                }
                return false
            }
            if (hsNext.has(keys[k])) {
                results[k] = null
                return false
            }
            return true
        })

        //wait, 有遇鎖定者方等候, 已達上限者以其鎖定之結果為準
        let isWait = ks.some((k) => {
            return results[k] !== null
        })
        if (isWait && !await wait()) {
            isEnd = true
            ks = ks.filter((k) => {
                return results[k] === null
            })
        }
    }

    let bad = results.find((rr) => {
        return rr !== null && !rr.ok
    })
    return { ...r, ok: r.ok && bad === undefined, error: bad === undefined ? r.error : bad.error, results }
}


export default runLocked
export { genLockWait, isBatchFailed }
