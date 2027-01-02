import { types } from 'util'
import get from 'lodash-es/get.js'
import isDate from 'lodash-es/isDate.js'
import isfun from 'wsemi/src/isfun.mjs'
import { isBinCol } from 'w-orm-reladb/src/cvBytes.mjs'
import { getColKind } from 'w-orm-reladb/src/cvFind.mjs'


//欄位值有無可寫入之形式(R-VALFORM, 見sgud/rule/rulebook_valform.md)
//字串、數值、布林、日期與二進位以外之值只能以String(v)寫入語句: 一般物件成為[object Object], 陣列成為逗號相連之文字, 寫入成功而內容已失, 故須拒絕


//KINDS_VALUE, 數值、日期、布林欄(getColKind之分類): 所給之文字由Jet換算為該欄之值, 不能換算者由Jet拒絕
const KINDS_VALUE = ['int', 'num', 'date', 'dateonly', 'bool']


//RE_TEXT, model內以字串所寫之型別何者為文字欄
const RE_TEXT = /char|text|clob|memo|string|enum|uuid|guid|json/i


/**
 * 由model之宣告判定欄位是否以文字存放
 *
 * 註: 宣告為二進位者亦計入：於Jet確為二進位者不用本判定，用到者只有於Jet為文字之欄(見bytes.mjs)
 *
 * @param {Object} attrs 輸入model之rawAttributes
 * @param {String} c 輸入欄位名
 * @returns {Boolean} 回傳布林值
 */
function isTextCol(attrs, c) {
    let type = get(attrs, [c, 'type'])
    if (typeof type === 'string') {
        return isBinCol(type) || RE_TEXT.test(type)
    }
    return !KINDS_VALUE.includes(getColKind(attrs, c)) && get(type, 'key') !== 'TIME'
}


//hasText, 物件轉為文字時是否有自己之寫法(如Decimal、moment), 而非Object.prototype之[object Object]
let hasText = (v) => {
    return isfun(v[Symbol.toPrimitive]) || (isfun(v.toString) && v.toString !== Object.prototype.toString)
}


/**
 * 取沒有可寫入形式之欄位值之種類
 *
 * 註: 有自己之文字寫法之物件，於文字欄仍拒絕(由存入之文字看不出原為何物)，於其他欄由Jet換算其文字
 * 註: 包裝物件(Symbol者除外)同其內之值，日期物件另有寫法
 *
 * @param {*} v 輸入欄位值，位元組值與Blob須先排除(見bytes.mjs)
 * @param {Boolean} [bText=false] 輸入是否為文字欄
 * @returns {String} 回傳種類之固定詞彙，有可寫入之形式者回傳空字串
 */
function getNoForm(v, bText = false) {
    if (isfun(v)) {
        return 'a function'
    }
    if (typeof v === 'symbol') {
        return 'a symbol'
    }
    if (typeof v !== 'object' || v === null || isDate(v)) {
        return ''
    }
    if (types.isBoxedPrimitive(v)) {
        return types.isSymbolObject(v) ? 'a symbol' : ''
    }
    if (Array.isArray(v)) {
        return 'an array'
    }
    return bText || !hasText(v) ? 'an object' : ''
}


export { isTextCol, getNoForm }
