import path from 'path'
import os from 'os'
import fs from 'fs'
import genID from 'wsemi/src/genID.mjs'
import get from 'lodash-es/get.js'
import isobj from 'wsemi/src/isobj.mjs'
import isarr from 'wsemi/src/isarr.mjs'
import isbol from 'wsemi/src/isbol.mjs'
import isstr from 'wsemi/src/isstr.mjs'
import pmRetry from 'wsemi/src/pmRetry.mjs'
import execProcess from 'wsemi/src/execProcess.mjs'
import { ownErr } from 'w-orm-reladb/src/ownErr.mjs'
import ensureBins from './ensureBins.mjs'
import readRows, { parseObj } from './readRows.mjs'


//透過connMDB.exe(one-shot)操作Access mdb
//exe使用Windows內建Jet 4.0引擎(32-bit)與內建.NET Framework 4.x, 目標機不需安裝任何東西
//exe不隨npm包發布, 由ensureBins(wsemi之fsEnsureBins)於首次使用時依bin/manifest.json取得並校驗(制式規格: 外部執行檔之存放下載校驗與離線)
//協定: 寫入fpIn(JSON)後呼叫exe, exe執行完寫fpRes(JSON), 查詢結果逐列寫jsonl檔
//中介檔(fpIn, fpRes, jsonl)寫在作業系統暫存資料夾, 不寫在快取資料夾(快取內容由清單校驗, 且可能為共用或唯讀); fpIn含連線設定(加密檔之密碼), 不論成敗與逾時皆於該次執行後刪除(R-TEMPFILE-01)


//Jet引擎之錯誤編號, 由exe取自OleDbError之SQLState(如3022重複鍵, 3058主鍵為Null, 3464型別不符)
//以數字判定錯誤類別而不比對錯誤訊息文字, 因該訊息隨系統語系而異
//註: 3022涵蓋主鍵與其他唯一索引之衝突, 兩者無從由錯誤碼區辨,
//    故呼叫端若須確認係主鍵衝突, 仍應另行核對該主鍵是否確實存在
const CODE_DUP_KEY = 3022 //重複鍵: 主鍵或唯一索引衝突
const CODE_LOCKED = 3218 //他方鎖定中(Could not update; currently locked): 多行程同時寫入同一檔時, 引擎內建之等待逾時後回報(已實測)


//連線開啟失敗之重試設定
//Jet以.ldb鎖檔協調多連線存取, 而本套件為one-shot(每次呼叫各自開啟與關閉連線),
//高頻開關下多行程或同行程多連線併發時, 該鎖檔之競爭會間歇令開啟失敗(Jet 3734),
//已實機重現: 未重試時跨行程併發save出現寫入遺失, 單行程useStable為false時出現逐筆失敗。
//此類失敗發生於連線開啟階段, 該次呼叫尚未執行任何指令(由exe之openFailed標記保證,
//exe於開啟失敗時一律中止其後cmds), 故重試整批為安全且不會重複套用寫入。
//同一併發開啟下另有四種錯誤已實機重現(探測: 純讀、零寫入、每輪換新mdb複本、16並行, 約0.7~1.2%之呼叫於首次嘗試開啟失敗, 皆為openFailed):
//  3031 Not a valid password.(無密碼之檔、連線字串不帶密碼亦出現)
//  3049 Cannot open database ''.(檔名為空字串)
//  3045 Could not use ''; file already in use.(檔名為空字串)
//  3356 You attempted to open a database that is already opened exclusively by user ... Try again when the database is available.(連線字串無任何獨占設定)
//其訊息中之檔名為空字串(3734亦曾見使用者與主機名稱為空字串, 但非必然), 推測為引擎讀到另一連線正在建立或釋放時尚未就緒之鎖檔狀態(機制未證實);
//實測檔案本身完好, 重試即可開啟(同樣之探測於納入前800次中7次失敗, 納入後800/800成功; 多數於第2次嘗試即恢復)。
//僅白名單錯誤碼重試: 3734(已實測之鎖競爭)、3050(鎖檔無法建立)、3045、3031、3049、3356(上述併發開啟時之暫態);
//白名單係依實測所見之碼, 非窮舉; 檔案不存在(3024)/格式不符(3343)/無錯誤碼等永久性開啟失敗不重試, 直接回報。
//註: 3031(真實之密碼錯誤)、3049(檔案毀損)、3045與3356(被他程序獨占)亦可為永久性, 無從由錯誤碼區辨,
//    故這類失敗同樣重試至用盡後才回報(結果與訊息不變), 代價為多花時間: 各次嘗試間隔25ms×序號, 7次間隔合計700ms, 另加8次啟動exe(各約0.3秒),
//    實測錯誤密碼由約0.33秒變為約3.4秒才回報
const nTryOpen = 8
const msTryOpen = 25
const codesTryOpen = [3734, 3050, 3045, 3031, 3049, 3356]


//結果檔與查詢輸出檔被占用(如防毒軟體掃描中)而讀不到時之重讀設定: 至多重讀3次, 間隔25ms×序號; 檔案不存在、內容不合法者不重讀
const nReadAgain = 3
const msReadAgain = 25


//中介檔刪不掉(執行檔剛被結束而檔案尚未釋放, 或被占用)時之重試設定: 至多8次嘗試, 間隔25ms×序號
const nTryDel = 8
const msTryDel = 25


//以下為本模組之固定詞彙reject(R-DIAG: WOrmMdb之outErr據以原樣交出; 其餘reject為Jet引擎、執行檔之取得與執行之錯誤, 屬外來值, 由WOrmMdb經diag.err)

//exe未產出結果檔且無執行錯誤文字
const ERR_NO_RES = 'connMDB.exe did not produce result file'

//有結果檔而讀不到、非合法JSON物件或形狀不是執行檔所產出者(見isRes): 無從得知exe已執行到何處, 寫入類之結果不明(R-ROWS-02)
const ERR_BAD_RES = 'can not read result file of connMDB.exe'

//exe回報查詢成功而其輸出檔不存在、讀不到、任一行非合法JSON物件或列數與回報者不同: 不得回部分列或空陣列(R-ROWS-01)
const ERR_BAD_ROWS = 'can not read query results of connMDB.exe'


//非Windows時之固定詞彙reject(connMDB.exe為Windows執行檔; 先於取得執行檔檢查, 不下載), WOrmMdb之outErr據以原樣交出
const ERR_NOT_WIN = 'operating system is not windows'


//全部固定詞彙字串, 供WOrmMdb之outErr辨識(ERR_NOT_WIN須先宣告)
const ERRS_JET = [ERR_NO_RES, ERR_BAD_RES, ERR_BAD_ROWS, ERR_NOT_WIN]


/**
 * 產生逾時之錯誤，固定詞彙，以ownErr登記令WOrmMdb原樣交出
 *
 * 註: 執行檔已被結束，逾時當下寫入類語句是否已生效無從得知(結果不明)，故不自動重試
 *
 * @ignore
 */
function getErrTimeout() {
    let err = ownErr('query timeout')
    err.code = 'TIMEOUT'
    return err
}


/**
 * 判斷結果檔之內容是否為執行檔所產出之形狀(R-ROWS-02)，不是者其逐筆結果與錯誤文字皆不可信
 *
 * 註: 成功者逐筆結果與指令一一對應且皆成功；
 * 失敗者可於失敗處停止故逐筆結果可少於指令數，且有失敗之一筆，或只有整批之錯誤文字(請求檔讀不到、交易提交失敗、指令不完整，此時逐筆結果可為空或皆成功)
 *
 * @ignore
 */
function isRes(res, nCmd) {
    if (!isbol(res.ok) || !isarr(res.results)) {
        return false
    }

    //nBad, 失敗之筆數
    let nBad = 0
    for (let rr of res.results) {
        if (!isobj(rr) || !isbol(rr.ok)) {
            return false
        }
        nBad += rr.ok ? 0 : 1
    }

    if (res.ok) {
        return nBad === 0 && res.results.length === nCmd
    }
    return res.results.length <= nCmd && isstr(res.error) && (nBad > 0 || res.error !== '')
}


/**
 * 讀取檔案，被占用等讀不到者短暫重讀，檔案不存在與內容不合法者直接拋出
 *
 * @ignore
 */
function readAgain(fun) {
    return pmRetry(fun, {
        maxAttempts: nReadAgain + 1,
        delayMs: (n) => {
            return msReadAgain * n
        },
        shouldRetry: (r) => {
            //系統錯誤(帶code)方重讀; 內容不合法與列數不符者無code
            let code = r.status === 'rejected' && r.reason ? r.reason.code : undefined
            return typeof code === 'string' && code !== 'ENOENT'
        },
    })
}


//fnExe
const fnExe = `connMDB.exe`


/**
 * 取得connMDB.exe之絕對路徑
 *
 * 註: 每次呼叫皆經ensureBins, 其於本行程首次使用時校驗大小與SHA-256, 之後以檔案識別判定未變者不重複雜湊
 * 註: 取得失敗(離線缺檔, 下載失敗, 雜湊不符等)時reject帶code之Error, 此時尚未執行任何指令
 * 註: 非Windows時reject固定訊息ERR_NOT_WIN, 不下載執行檔
 *
 * @ignore
 */
async function getProg() {
    if (process.platform !== 'win32') {
        return Promise.reject(ERR_NOT_WIN)
    }
    let bins = await ensureBins({ names: fnExe })
    return bins[fnExe]
}


/**
 * 開啟mdb操作物件
 *
 * @param {Object} [db={}] 輸入資料庫設定物件
 * @param {String} [db.path] 輸入mdb檔案位置字串
 * @param {String} [db.password=''] 輸入資料庫密碼字串, 空字串代表無密碼
 * @param {Object} [cfg={}] 輸入設定物件
 * @param {Integer} [cfg.timeoutMs=null] 輸入每次啟動執行檔之時限毫秒整數, 預設null代表不限, WOrmMdb恆給予(opt.queryTimeoutMs)
 * @param {Function} [cfg.onDelFailed=null] 輸入中介檔經重試仍刪不掉時之通知函數, 傳入最後一次之錯誤, 每次啟動執行檔至多呼叫一次, 預設null
 * @returns {Object} 回傳操作物件{run,query,execute,create}
 */
function jetOpen(db, cfg = {}) {
    let { timeoutMs = null, onDelFailed = null } = cfg

    /**
     * 低階執行, 一次呼叫exe跑完全部cmds
     *
     * 註: 個別cmd之失敗一律經results逐筆回報而不reject, 令呼叫端得以errorCode判別衝突與其他錯誤並各自處置;
     * reject者為: 執行檔取得失敗、exe未產出結果檔(ERR_NO_RES或執行錯誤文字)、結果檔讀不到或內容不合法(ERR_BAD_RES)、查詢結果讀不完整(ERR_BAD_ROWS)、逾時(query timeout, code為TIMEOUT)
     * 註: 連線開啟失敗(openFailed, 即零語句已執行)且錯誤碼屬可重試之併發開啟暫態(鎖競爭類與讀到未就緒狀態類)時整批重試, 至多8次嘗試, 見codesTryOpen之說明;
     * 重試耗盡或不可重試者, 回傳之結果物件仍帶openFailed為true, 供呼叫端辨識為整批性錯誤; 逾時與其他reject不重試, 各次嘗試分別計時
     *
     * @param {Array} cmds 輸入指令陣列, 各項為{type,sql,stopOnError}
     * @param {Object} [opt={}] 輸入設定物件
     * @param {Boolean} [opt.useTransaction=false] 輸入是否將整批cmds包在單一交易內, 任一失敗即回滾
     * @param {Boolean} [opt.rowsOnError=false] 輸入是否只於失敗時讀取失敗指令前一筆查詢之輸出檔(供多筆insert於交易內核對主鍵), 其餘查詢之結果不帶rows, 預設false代表讀取全部查詢之輸出檔;
     * 交易成功時不讀取任何輸出檔, 故不會於資料已提交後因輸出檔讀不到而reject(R-INS-01)
     * @returns {Promise} 回傳Promise，resolve回傳{ok,error,stopped,rolledBack,openFailed,results}
     */
    async function run(cmds, opt = {}) {

        //整批重試, 僅限[開啟失敗且零語句已執行]且錯誤碼屬鎖競爭類者
        return pmRetry(() => {
            return runOnce(cmds, opt)
        }, {
            maxAttempts: nTryOpen,

            //delay, 線性退避
            delayMs: (n) => {
                return msTryOpen * n
            },

            shouldRetry: (r) => {

                //check, 非開啟失敗即定案; runOnce之reject(逾時、讀取失敗等)不重試
                if (r.status !== 'fulfilled' || r.value.openFailed !== true) {
                    return false
                }

                //check, 永久性開啟失敗(檔案不存在/格式不符/無錯誤碼等)不重試, 直接回報
                return codesTryOpen.indexOf(get(r.value.results, [0, 'errorCode'])) >= 0
            },
        })
    }


    /**
     * 刪除一次exe呼叫之中介檔，刪不掉者短暫重試，仍刪不掉者經onDelFailed通知，不拋錯亦不改變該次呼叫之結果
     *
     * @ignore
     */
    async function delTemps(fps) {
        let errLast = null

        //rest, 尚未刪除者
        let rest = fps

        await pmRetry(() => {
            rest = rest.filter((fp) => {
                try {
                    fs.unlinkSync(fp)
                }
                catch (err) {
                    //不存在者視為已刪除
                    if (err.code !== 'ENOENT') {
                        errLast = err
                        return true
                    }
                }
                return false
            })
            return rest.length
        }, {
            maxAttempts: nTryDel,
            delayMs: (n) => {
                return msTryDel * n
            },
            shouldRetry: (r) => {
                return r.value > 0
            },
        })

        if (rest.length > 0 && onDelFailed !== null) {
            onDelFailed(errLast)
        }
    }


    /**
     * 執行一次exe呼叫
     *
     * @ignore
     */
    async function runOnce(cmds, opt = {}) {

        //prog, 取得失敗時整批reject(尚未執行任何指令)
        let prog = await getProg()

        //fdTmp
        let fdTmp = os.tmpdir()

        //useTransaction
        let useTransaction = opt.useTransaction === true

        //id
        let id = genID()

        //fpIn, fpRes, fpIn含連線設定(加密檔之密碼)
        let fpIn = path.join(fdTmp, `_${id}_in.json`)
        let fpRes = path.join(fdTmp, `_${id}_res.json`)

        //fpOuts, 為query類指令配置jsonl輸出檔, 以cmd索引為鍵以免因失敗略過而錯位
        let fpOuts = {}
        cmds = cmds.map((c, k) => {
            if (c.type === 'query') {
                let fpOut = path.join(fdTmp, `_${id}_q${k}.jsonl`)
                fpOuts[k] = fpOut
                return { ...c, fpOut }
            }
            return c
        })

        try {

            //save
            fs.writeFileSync(fpIn, JSON.stringify({ db, useTransaction, cmds }), 'utf8')

            //execProcess, 逾時者由其結束執行檔及子行程; 是否逾時以觀察事件判定, 不比對訊息文字
            let errTemp = null
            let isTimeout = false
            await execProcess(prog, [fpIn, fpRes], {
                timeout: timeoutMs,
                onTrace: (ev) => {
                    if (ev.type === 'settle' && ev.reason === 'timeout') {
                        isTimeout = true
                    }
                },
            })
                .catch((err) => {
                    errTemp = err.toString()
                })

            //check, 逾時, 先於讀取結果檔: 被結束之執行檔可能留下不完整之檔案
            if (isTimeout) {
                throw getErrTimeout()
            }

            //res
            let res = await readRes(fpRes, errTemp, cmds.length)

            //rrs, needRows, 首錯即停故末筆結果即失敗者
            let rrs = res.results
            let kLast = rrs.length - 1
            let needRows = (k) => {
                return opt.rowsOnError !== true || (k === kLast - 1 && !rrs[kLast].ok)
            }

            //read query results, 僅該筆query成功者方有輸出檔
            let results = []
            for (let [k, rr] of rrs.entries()) {
                if (cmds[k].type === 'query' && rr.ok && needRows(k)) {
                    rr = { ...rr, rows: await getRows(fpOuts[k], rr.count) }
                }
                results.push(rr)
            }
            res.results = results

            return res
        }
        finally {

            //正常、失敗與逾時皆刪除中介檔
            await delTemps([fpIn, fpRes, ...Object.values(fpOuts)])

        }
    }


    /**
     * 讀取結果檔
     *
     * 註: 區分[exe沒有產出]與[有結果檔而讀不到或內容不合法], 後者無從得知exe已執行到何處
     *
     * @ignore
     */
    async function readRes(fpRes, errTemp, nCmd) {
        let res = null
        try {
            res = await readAgain(() => {
                return parseObj(fs.readFileSync(fpRes))
            })
        }
        catch (err) {
            if (err.code === 'ENOENT') {
                return Promise.reject(errTemp || ERR_NO_RES)
            }
            return Promise.reject(ERR_BAD_RES)
        }

        //check
        if (!isRes(res, nCmd)) {
            return Promise.reject(ERR_BAD_RES)
        }

        return res
    }


    /**
     * 讀取單一查詢之輸出檔，不存在、讀不到、不合法或列數不符者一律以固定詞彙reject
     *
     * @ignore
     */
    async function getRows(fpOut, count) {
        try {
            return await readAgain(() => {
                return readRows(fpOut, count)
            })
        }
        catch (err) {
            return Promise.reject(ERR_BAD_ROWS)
        }
    }


    /**
     * 執行單一指令並於失敗時reject, 供只關心成敗之呼叫點使用
     *
     * @ignore
     */
    async function runOne(cmd, opt = {}) {
        let res = await run([cmd], opt)
        if (!res.ok) {
            return Promise.reject(res.error)
        }
        return res.results[0]
    }


    return {

        //低階, 多指令一次往返, 逐筆結果
        run,

        //查詢, 回傳數據陣列
        query: async (sql) => {
            let rr = await runOne({ type: 'query', sql })
            return rr.rows
        },

        //執行(insert/update/delete), 回傳{ok,n}
        execute: async (sql) => {
            let rr = await runOne({ type: 'execute', sql })
            return rr
        },

        //建立新mdb檔(db.password非空則建立加密檔)
        create: async () => {
            let rr = await runOne({ type: 'create' })
            return rr
        },

    }
}


export default jetOpen
export { CODE_DUP_KEY, CODE_LOCKED, ERRS_JET }
