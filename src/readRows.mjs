import fs from 'fs'
import isobj from 'wsemi/src/isobj.mjs'
import u8arr2str from 'wsemi/src/u8arr2str.mjs'


//讀取connMDB.exe之查詢輸出檔(jsonl, 每列一個JSON物件, 以\n結尾, UTF-8)
//
//以位元組0x0A分行而不用Node之readline: readline另以\r、U+2028、U+2029分行, 而JSON字串內可有未跳脫之U+2028與U+2029, 會把一列切成兩段;
//UTF-8之多位元組字元不含0x0A位元組, 故於位元組層切行恆切在字元邊界, 整行湊齊後才解碼, 字元跨塊時不毀損;
//逐塊讀取而不把整檔讀成一個字串: 查詢結果可大於單一字串之長度上限


/**
 * 由執行檔所寫之位元組解析出一個JSON物件，結果檔與查詢輸出檔之每一行共用
 *
 * 註: 以嚴格UTF-8解碼，含非合法位元組者視為內容毀損而拋錯，不換成U+FFFD；非JSON物件者(null、數值、字串、布林、陣列)亦拋錯
 *
 * @param {Uint8Array} buf 輸入位元組
 * @returns {Object} 回傳物件
 */
function parseObj(buf) {
    let r = u8arr2str(buf, { returnWithStateAndMsg: true })
    if (r.state !== 'success') {
        throw new Error('invalid utf-8')
    }
    let o = JSON.parse(r.msg)
    if (!isobj(o)) {
        throw new Error('not a json object')
    }
    return o
}


/**
 * 由位元組區塊序列解析出全部列
 *
 * 註: 最後一行可無換行; 除此之外之空行、不完整或非JSON物件之行一律拋錯, 不略過(R-ROWS-01)
 *
 * @param {AsyncIterable|Iterable} chunks 輸入Buffer區塊之序列，如fs.createReadStream之回傳
 * @returns {Promise} 回傳Promise，resolve回傳列陣列，任一行非合法JSON物件或讀取失敗時reject
 */
async function parseRows(chunks) {
    let rows = []

    //parts, 尚未遇到換行之區塊片段, 遇換行才合併, 令跨多塊之長行不重複複製
    let parts = []

    //addLine
    let addLine = (buf) => {
        if (parts.length > 0) {
            parts.push(buf)
            buf = Buffer.concat(parts)
            parts = []
        }
        rows.push(parseObj(buf))
    }

    for await (let chunk of chunks) {
        let start = 0
        let end = chunk.indexOf(0x0A)
        while (end >= 0) {
            addLine(chunk.subarray(start, end))
            start = end + 1
            end = chunk.indexOf(0x0A, start)
        }
        if (start < chunk.length) {
            parts.push(chunk.subarray(start))
        }
    }

    //最後一行無換行
    if (parts.length > 0) {
        addLine(Buffer.alloc(0))
    }

    return rows
}


/**
 * 讀取查詢輸出檔之全部列，並與執行檔回報之列數核對
 *
 * @param {String} fp 輸入查詢輸出檔路徑字串
 * @param {Integer} count 輸入執行檔回報之列數整數
 * @returns {Promise} 回傳Promise，resolve回傳列陣列，檔案不存在、讀不到、任一行非合法JSON物件或列數不符時reject
 */
async function readRows(fp, count) {
    let rows = await parseRows(fs.createReadStream(fp))
    if (rows.length !== count) {
        throw new Error('number of rows does not match')
    }
    return rows
}


export default readRows
export { parseRows, parseObj }
