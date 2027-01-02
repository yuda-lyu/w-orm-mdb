import each from 'lodash-es/each.js'
import isDate from 'lodash-es/isDate.js'
import isarr from 'wsemi/src/isarr.mjs'
import isbol from 'wsemi/src/isbol.mjs'
import chkOrmStr from 'wsemi/src/chkOrmStr.mjs'
import { ownErr } from 'w-orm-reladb/src/ownErr.mjs'
import { YEAR_MIN, YEAR_MAX, inJetDate } from './dateRange.mjs'
import { isPkCol } from './pk.mjs'
import { getNoForm } from './valForm.mjs'


//以Date.prototype之方法取本地分量, 不讀物件自帶或子類別覆寫之方法, 令序列化之值即檢核之值(見dateRange.mjs)
const getFullYear = Date.prototype.getFullYear
const getMonth = Date.prototype.getMonth
const getDate = Date.prototype.getDate
const getHours = Date.prototype.getHours
const getMinutes = Date.prototype.getMinutes
const getSeconds = Date.prototype.getSeconds


//產生送交Jet引擎執行之SQL文字
//
//本模組僅產生固定形狀之語句: 全表查詢、依主鍵查詢、依主鍵清單查詢(僅供insert撞鍵核對之快速路徑)、常值相等之判定(僅供多筆insert核對同批內之主鍵變體)、欄位是否為二進位之判定、插入、依主鍵更新、依主鍵刪除、清空全表。
//主鍵之定位(查詢、更新、刪除)一律用=而不用IN下結論, 因Jet對長字串之IN與=不等價(已實測255個é之主鍵IN不中而=命中)。
//複雜查詢條件($in、$nin、$regex等)一律不送Jet, 而由Jet取回全部數據後於記憶體sqlite內過濾(見queryMemory.mjs),
//因Access之SQL方言不支援該些運算子。故此處不需要通用之WHERE產生器。
//
//註: 舊版係以sequelize之logging回調反推SQL文字, 已不採用。其有二問題:
//    一為getInsert實際會對記憶體sqlite執行INSERT(產生副作用, 同一主鍵重試即撞唯一約束),
//    二為值置換未對字串做跳脫(值內含單引號即產出壞SQL)。


/**
 * 轉為Jet之識別字(資料表名、欄位名)
 *
 * 註: Access以中括號引用識別字，其內不支援跳脫，故一律移除中括號字元
 *
 * @param {String} s 輸入識別字字串
 * @returns {String} 回傳Jet識別字字串
 */
function escId(s) {
    let t = String(s).replace(/[[\]]/g, '')

    //孤立代理, 識別字(資料表名、欄位名)經exe之UTF-8轉換會被改寫為U+FFFD而指向另一個資料表或欄位, 為建構時opt.cl等檢核之最後一道防線(同escVal);
    //不檢NUL; 固定詞彙不回顯值
    let why = chkOrmStr(t, { nul: false })
    if (why !== null) {
        throw ownErr(`invalid identifier: ${why}`)
    }

    return `[${t}]`
}


/**
 * 轉為Jet之值常值
 *
 * 註: 字串以單引號包覆，內部單引號以連續兩個單引號跳脫(Jet之標準跳脫方式)
 * 註: 不可用N'...'前綴，該為SQL Server語法，Jet不支援
 * 註: Buffer以0x...表示，長度0者以空字串表示(Jet視0x為語法錯誤)；只有二進位欄之值會是Buffer，其他欄位之位元組值已由寫入前檢核拒絕(見bytes.mjs，R-BYTES)
 * 註: 日期物件以#...#表示(本地分量，秒以下捨去；本地年須在100–9999，否則拋出，見dateRange.mjs)，字串則維持引號由Jet自行隱式轉換
 * 註: 沒有可寫入之形式者拋出(見valForm.mjs，R-VALFORM)；此處不知欄型，文字欄之有自己之文字寫法之物件由寫入前檢核拒絕
 *
 * @param {*} v 輸入值
 * @returns {String} 回傳Jet值常值字串
 */
function escVal(v) {

    //null
    if (v === null || v === undefined) {
        return 'NULL'
    }

    //Buffer
    if (Buffer.isBuffer(v)) {
        return v.length > 0 ? `0x${v.toString('hex')}` : `''`
    }

    //boolean
    if (isbol(v)) {
        return v ? 'True' : 'False'
    }

    //number, 以typeof判定而非isnum, 因isnum對NaN為false會令其落入字串分支而產出'NaN'
    if (typeof v === 'number') {
        if (!isFinite(v)) {
            return 'NULL' //NaN與Infinity於Jet無對應表示
        }
        return String(v)
    }

    //date, 本地年須在Jet可存放之範圍(Jet於年0–99靜默改年、年>=10000報語法錯), 越界者拋出且不回顯值;
    //此為寫入前整批預檢(WOrmMdb.mjs之chkDates)之最後一道防線, 令任何寫入路徑皆不可能產出越界常值
    if (isDate(v)) {
        if (!inJetDate(v)) {
            throw ownErr(`invalid data: date is not a valid time in years ${YEAR_MIN}-${YEAR_MAX}`)
        }
        let p = (n, w = 2) => {
            return String(n).padStart(w, '0')
        }
        let s = `${getFullYear.call(v)}-${p(getMonth.call(v) + 1)}-${p(getDate.call(v))} ${p(getHours.call(v))}:${p(getMinutes.call(v))}:${p(getSeconds.call(v))}`
        return `#${s}#`
    }

    //沒有可寫入之形式者(一般物件、陣列、函數等), 為寫入前整批預檢(WOrmMdb.mjs之chkBytes)之最後一道防線, 令其不以[object Object]等文字寫入(R-VALFORM)
    let what = getNoForm(v)
    if (what !== '') {
        throw ownErr(`invalid data: ${what} can not be stored`)
    }

    //string與其餘型別, 包裝物件與有自己之文字寫法之物件以String(v)取為原始字串(後續檢核與跳脫皆作用於同一個原始字串)
    let s = typeof v === 'string' ? v : String(v)

    //孤立代理, 經exe之UTF-8轉換會被改寫為U+FFFD而使寫入值與讀回值不同(或定位到他筆), 為寫入前整批預檢(WOrmMdb.mjs之chkWf)的最後一道防線:
    //此處為字串值進入SQL文字之唯一出口(識別字另見escId), 故不論值來自欄位值、型別轉換(String(v))、自訂toString或存取器之後續讀取, 皆不可能產出含孤立代理之常值;
    //不檢NUL(值之NUL不屬共用檢核, NUL於Jet由SQL文字截斷而報錯, 現況行為不變)
    let why = chkOrmStr(s, { nul: false })
    if (why !== null) {
        throw ownErr(`invalid data: ${why}`)
    }

    return `'${s.replace(/'/g, `''`)}'`
}


/**
 * 取數據內屬於資料表欄位之鍵值對
 *
 * 註: 濾除非欄位之鍵，避免產出Jet不認得之欄位名
 * 註: 值為undefined者不納入語句，令該欄位保留資料庫端之現值
 * 註: 只取自有屬性且欄名不作為路徑字串解析，欄名含.者亦依其完整名稱取值(R-PATH-01)
 *
 * @ignore
 * @param {Array} cols 輸入資料表欄位名陣列
 * @param {Object} data 輸入數據物件
 * @returns {Array} 回傳[{k,v}]陣列
 */
function pickCols(cols, data) {
    let rs = []
    each(cols, (k) => {
        let v = Object.prototype.hasOwnProperty.call(data, k) ? data[k] : undefined
        if (v === undefined) {
            return
        }
        rs.push({ k, v })
    })
    return rs
}


/**
 * 產生全表查詢語句
 *
 * @param {String} tableName 輸入資料表名稱字串
 * @returns {String} 回傳SQL字串
 */
function getSelectAll(tableName) {
    return `SELECT * FROM ${escId(tableName)}`
}


/**
 * 產生依主鍵查詢語句
 *
 * @param {String} tableName 輸入資料表名稱字串
 * @param {String} pk 輸入主鍵欄位名字串
 * @param {String|Number} pkv 輸入主鍵值
 * @returns {String} 回傳SQL字串
 */
function getSelectByPk(tableName, pk, pkv) {
    return `SELECT * FROM ${escId(tableName)} WHERE ${escId(pk)} = ${escVal(pkv)}`
}


/**
 * 產生依主鍵清單查詢語句，僅取主鍵欄位
 *
 * 註: 供insert於偵測到重複鍵錯誤後，核對該些主鍵是否確實已存在，
 * 藉以區辨[主鍵已存在]與[撞及其他唯一索引]，因Jet之錯誤碼3022涵蓋兩者
 *
 * @param {String} tableName 輸入資料表名稱字串
 * @param {String} pk 輸入主鍵欄位名字串
 * @param {Array} pkvs 輸入主鍵值陣列
 * @returns {String} 回傳SQL字串，清單為空時回傳null
 */
function getSelectByPks(tableName, pk, pkvs) {

    //check
    if (!isarr(pkvs) || pkvs.length === 0) {
        return null
    }

    //vs
    let vs = pkvs.map((v) => {
        return escVal(v)
    })

    return `SELECT ${escId(pk)} FROM ${escId(tableName)} WHERE ${escId(pk)} IN (${vs.join(', ')})`
}


/**
 * 產生由Jet判定一值與各值是否相等之查詢語句，不讀取任何資料表，回傳一列，第j欄(c0、c1…)為是否等於第j個值(1或0)
 *
 * 註: 兩常值之=與[主鍵欄 = 常值]為同一判定(已於1033、1028、1041三種排序規則逐字元實測，0處不同)
 *
 * @param {String} v 輸入字串
 * @param {Array} vs 輸入待比較之字串陣列
 * @returns {String} 回傳SQL字串
 */
function getEquals(v, vs) {
    let cs = vs.map((_v, j) => {
        return `IIF(${escVal(v)} = ${escVal(_v)}, 1, 0) AS ${escId(`c${j}`)}`
    })
    return `SELECT ${cs.join(', ')}`
}


/**
 * 產生判定欄位於Jet是否為二進位之查詢語句，回傳一列一欄v，由isBinRow判讀
 *
 * 註: 以恆假之查詢與文字常值聯集，其欄型由該欄位決定：二進位欄之a成為位元組61 00，經執行檔以base64輸出為YQA=，文字、數值、日期、是否欄仍為a(已實測，空表亦同)
 * 註: Jet之聯集查詢須有來源資料表，故以恆有一列之Count(*)供給
 *
 * @param {String} tableName 輸入資料表名稱字串
 * @param {String} col 輸入欄位名字串
 * @returns {String} 回傳SQL字串
 */
function getIsBin(tableName, col) {
    let t = escId(tableName)
    return `SELECT ${escId(col)} AS [v] FROM ${t} WHERE 1 = 0 UNION ALL SELECT 'a' AS [v] FROM (SELECT Count(*) AS [n] FROM ${t} WHERE 1 = 0) AS [x]`
}


/**
 * 判讀getIsBin之查詢結果
 *
 * 註: 查詢失敗者(如資料表無該欄)無從得知，依model之宣告視為二進位，由其後之語句回報原因
 *
 * @param {Object} rr 輸入該查詢之結果
 * @returns {Boolean} 回傳是否為二進位布林值
 */
function isBinRow(rr) {
    return !rr.ok || rr.rows[0].v !== 'a'
}


/**
 * 產生插入語句
 *
 * 註: Access不支援一次插入多組VALUES，故一次僅處理一筆
 *
 * @param {String} tableName 輸入資料表名稱字串
 * @param {Array} cols 輸入資料表欄位名陣列
 * @param {Object} data 輸入數據物件
 * @returns {String} 回傳SQL字串
 */
function getInsert(tableName, cols, data) {

    //kvs
    let kvs = pickCols(cols, data)

    //check
    if (kvs.length === 0) {
        return null
    }

    //ks, vs
    let ks = kvs.map((v) => {
        return escId(v.k)
    })
    let vs = kvs.map((v) => {
        return escVal(v.v)
    })

    return `INSERT INTO ${escId(tableName)} (${ks.join(', ')}) VALUES (${vs.join(', ')})`
}


/**
 * 取UPDATE之SET所寫入之各欄鍵值對，供產生更新語句與判定內容是否相同共用
 *
 * 註: 主鍵欄位(不分大小寫，見pk.mjs之isPkCol)不納入，避免更新時改動主鍵本身
 *
 * @param {Array} cols 輸入資料表欄位名陣列
 * @param {Object} data 輸入數據物件
 * @param {String} pk 輸入主鍵欄位名字串
 * @returns {Array} 回傳[{k,v}]陣列
 */
function getSets(cols, data, pk) {
    return pickCols(cols, data).filter((v) => {
        return !isPkCol(v.k, pk)
    })
}


/**
 * 產生依主鍵更新語句
 *
 * @param {String} tableName 輸入資料表名稱字串
 * @param {Array} cols 輸入資料表欄位名陣列
 * @param {Object} data 輸入數據物件
 * @param {String} pk 輸入主鍵欄位名字串
 * @param {String|Number} pkv 輸入主鍵值
 * @returns {String} 回傳SQL字串，無可更新欄位時回傳null
 */
function getUpdate(tableName, cols, data, pk, pkv) {

    //kvs
    let kvs = getSets(cols, data, pk)

    //check
    if (kvs.length === 0) {
        return null
    }

    //sets
    let sets = kvs.map((v) => {
        return `${escId(v.k)} = ${escVal(v.v)}`
    })

    return `UPDATE ${escId(tableName)} SET ${sets.join(', ')} WHERE ${escId(pk)} = ${escVal(pkv)}`
}


/**
 * 產生依主鍵刪除語句
 *
 * @param {String} tableName 輸入資料表名稱字串
 * @param {String} pk 輸入主鍵欄位名字串
 * @param {String|Number} pkv 輸入主鍵值
 * @returns {String} 回傳SQL字串
 */
function getDeleteByPk(tableName, pk, pkv) {
    return `DELETE FROM ${escId(tableName)} WHERE ${escId(pk)} = ${escVal(pkv)}`
}


/**
 * 產生清空全表語句
 *
 * @param {String} tableName 輸入資料表名稱字串
 * @returns {String} 回傳SQL字串
 */
function getDeleteAll(tableName) {
    return `DELETE FROM ${escId(tableName)}`
}


export {
    escId,
    escVal,
    getSelectAll,
    getSelectByPk,
    getSelectByPks,
    getEquals,
    getIsBin,
    isBinRow,
    getInsert,
    getSets,
    getUpdate,
    getDeleteByPk,
    getDeleteAll
}
