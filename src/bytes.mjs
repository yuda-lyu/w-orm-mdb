import get from 'lodash-es/get.js'
import isString from 'lodash-es/isString.js'
import isarr from 'wsemi/src/isarr.mjs'
import { isPkCol } from './pk.mjs'


//二進位欄與位元組值之判定及換算(R-BYTES)
//isBytes、isBinCol與toBuffer之判準同w-orm-reladb之src/cvBytes.mjs(其1.1.105未匯出), 俟其匯出後改用, 不得各自改動判準
//以instanceof判定而不用wsemi之isab、isblob: 每列每欄皆須判定, 後者每次需數微秒


//LEN_BYTES_MAX, 一列內各二進位欄合計之位元組數上限: Jet對單一語句之長度有限制(已實測合計1556444可而1556445報3360), 留餘裕給同列之其他欄位
const LEN_BYTES_MAX = 1500000


/**
 * 判定是否為位元組值(Buffer、型別陣列、DataView、ArrayBuffer、SharedArrayBuffer)
 *
 * @param {*} v 輸入任意值
 * @returns {Boolean} 回傳是否為位元組值布林值
 */
function isBytes(v) {
    return ArrayBuffer.isView(v) || v instanceof ArrayBuffer || v instanceof SharedArrayBuffer
}


/**
 * 複製位元組值所指之範圍，回傳同種類而不與原值共用記憶體者
 *
 * 註: 不用slice，因Buffer之slice與原值共用記憶體，長度0之SharedArrayBuffer之slice會拋錯(V8)
 *
 * @param {Buffer|TypedArray|DataView|ArrayBuffer|SharedArrayBuffer} v 輸入位元組值
 * @returns {Buffer|TypedArray|DataView|ArrayBuffer|SharedArrayBuffer} 回傳複本
 */
function copyBytes(v) {
    if (Buffer.isBuffer(v)) {
        return Buffer.from(v)
    }
    if (ArrayBuffer.isView(v)) {
        return new v.constructor(Uint8Array.from(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)).buffer)
    }
    let r = v instanceof SharedArrayBuffer ? new SharedArrayBuffer(v.byteLength) : new ArrayBuffer(v.byteLength)
    new Uint8Array(r).set(new Uint8Array(v))
    return r
}


/**
 * 判定model之欄位型別是否宣告為二進位: BLOB、STRING與CHAR之BINARY, 與以字串所寫而名稱含blob、binary、image者
 *
 * @param {Object|String} type 輸入欄位型別
 * @returns {Boolean} 回傳是否宣告為二進位布林值
 */
function isBinCol(type) {
    if (typeof type === 'string') {
        return /blob|binary|image/i.test(type)
    }
    return get(type, 'key') === 'BLOB' || get(type, '_binary') === true
}


/**
 * 取model宣告為二進位之欄位名陣列，主鍵欄以文字或數值定位故不計入
 *
 * @param {Object} attrs 輸入model之rawAttributes
 * @param {Array} cols 輸入欄位名陣列
 * @param {String} pk 輸入主鍵欄位名
 * @returns {Array} 回傳欄位名陣列
 */
function getDeclBins(attrs, cols, pk) {
    return cols.filter((c) => {
        return !isPkCol(c, pk) && isBinCol(get(attrs, [c, 'type']))
    })
}


/**
 * 將存入二進位欄之值換為Buffer：位元組值取其所指範圍，字串取其UTF-8，有限數字之陣列取各元素之低8位元
 *
 * @param {*} v 輸入非null與undefined之值
 * @returns {Buffer|null} 回傳Buffer，其他值不可存入故回傳null
 */
function toBinary(v) {
    if (ArrayBuffer.isView(v)) {
        return Buffer.from(v.buffer, v.byteOffset, v.byteLength)
    }
    if (isBytes(v)) {
        return Buffer.from(v)
    }
    if (isString(v)) {
        return Buffer.from(String(v))
    }

    //以Array.from展開, 令陣列之洞視為undefined而不合
    if (isarr(v) && Array.from(v).every(Number.isFinite)) {
        return Buffer.from(v)
    }

    return null
}


/**
 * 判定一列之各欄能否存入，並換算二進位欄之值
 *
 * 註: 不改寫傳入之列，換算後之值另行回傳
 * 註: 訊息為固定詞彙，不回顯值
 *
 * @param {Object} row 輸入一列數據
 * @param {Array} cols 輸入資料表欄位名陣列
 * @param {Set} bins 輸入二進位欄之欄位名集合
 * @param {String} root 輸入訊息所用之該列位置，如data[0]
 * @returns {Object} 回傳{msg,vs}，msg為不可存入之訊息，可存入者為null並附vs，vs為{欄名:Buffer}
 */
function cvRowBytes(row, cols, bins, root) {
    let kvs = []
    for (let c of cols) {
        let v = Object.prototype.hasOwnProperty.call(row, c) ? row[c] : undefined
        if (v === null || v === undefined) {
            continue
        }
        if (v instanceof Blob) {
            return { msg: `invalid data: a Blob can not be stored at [${root}.${c}]` }
        }
        if (!bins.has(c)) {
            if (isBytes(v)) {
                return { msg: `invalid data: bytes can not be stored at [${root}.${c}]` }
            }
            continue
        }
        let b = toBinary(v)
        if (b === null) {
            return { msg: `invalid data: only bytes, a string or an array of numbers can be stored at [${root}.${c}]` }
        }
        kvs.push([c, b])
    }

    //check, 合計超過上限者指出其中最長之欄
    let sum = kvs.reduce((n, [, b]) => {
        return n + b.length
    }, 0)
    if (sum > LEN_BYTES_MAX) {
        let [c] = kvs.reduce((a, b) => {
            return b[1].length > a[1].length ? b : a
        })
        return { msg: `invalid data: bytes are too long at [${root}.${c}], at most ${LEN_BYTES_MAX} bytes in one row` }
    }

    return { msg: null, vs: Object.fromEntries(kvs) }
}


/**
 * 將查詢所得各列之二進位欄由執行檔所給之base64字串換為Buffer，就地改寫
 *
 * @param {Array} rows 輸入查詢所得之列陣列
 * @param {Set} bins 輸入二進位欄之欄位名集合
 * @returns {Array} 回傳輸入之列陣列
 */
function cvReadBins(rows, bins) {
    for (let row of rows) {
        for (let c of bins) {
            if (typeof row[c] === 'string') {
                row[c] = Buffer.from(row[c], 'base64')
            }
        }
    }
    return rows
}


export { LEN_BYTES_MAX, isBytes, copyBytes, isBinCol, getDeclBins, toBinary, cvRowBytes, cvReadBins }
