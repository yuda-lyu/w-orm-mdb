import get from 'lodash-es/get.js'
import isString from 'lodash-es/isString.js'
import { isBytes, isBinCol } from 'w-orm-reladb/src/cvBytes.mjs'
import { isPkCol } from './pk.mjs'
import { getNoForm } from './valForm.mjs'


//二進位欄與位元組值之檢核及換算(R-BYTES)
//何者為位元組值(isBytes)、何種欄位型別宣告為二進位(isBinCol)之判定取自w-orm-reladb之src/cvBytes.mjs, 本套件不另備
//換算不用其toBuffer: 該函數不檢核所給之值, 陣列之洞、NaN與非數字元素皆存成0或轉為數字, 物件、數值等則拋錯或存成文字, 而本套件須拒絕之(見toBinary)
//Blob以instanceof判定而不用wsemi之isblob: 每列每欄皆須判定, 後者每次需數微秒


//LEN_BYTES_MAX, 一列內各二進位欄合計之位元組數上限: Jet對單一語句之長度有限制(已實測合計1556444可而1556445報3360), 留餘裕給同列之其他欄位
const LEN_BYTES_MAX = 1500000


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
    if (Array.isArray(v) && Array.from(v).every(Number.isFinite)) {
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
 * @param {Set} [texts=new Set()] 輸入文字欄之欄位名集合
 * @returns {Object} 回傳{msg,vs,bNoForm}，msg為不可存入之訊息，可存入者為null並附vs，vs為{欄名:Buffer}，bNoForm為是否因值沒有可寫入之形式而不可存入
 */
function cvRowBytes(row, cols, bins, root, texts = new Set()) {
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
            let what = getNoForm(v, texts.has(c))
            if (what !== '') {
                return { msg: `invalid data: ${what} can not be stored at [${root}.${c}]`, bNoForm: true }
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


export { LEN_BYTES_MAX, getDeclBins, toBinary, cvRowBytes, cvReadBins }
