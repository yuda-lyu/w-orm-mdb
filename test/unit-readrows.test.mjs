import assert from 'assert/strict'
import { constants } from 'buffer'
import { importSrc } from './tools/srcDir.mjs'


//spec: sgud/rule/rulebook_io.md 之 R-ROWS-01(查詢輸出檔之解析, src/readRows.mjs; 純函數, 不需Jet)
//  P1 以位元組0x0A分行: 字串內未跳脫之U+2028、U+2029、U+0085與跳脫之\r、\n皆不切斷一列
//  P2 逐塊讀取而多位元組字元跨塊不毀損, 與切塊位置無關
//  P3 最後一行可無換行; 空行、不完整、非JSON與非JSON物件(null、數值、字串、布林、陣列)之行一律拋錯
//  P4 內容總長超過單一字串之長度上限亦可讀完
//  P5 以嚴格UTF-8解碼: 含非合法位元組之行拋錯, 不換成U+FFFD


describe('unit-readrows', function() {

    this.timeout(120000)

    let parseRows = null

    before(async function() {
        parseRows = (await importSrc('readRows.mjs')).parseRows
    })

    let rows = [
        { id: 'a', name: '一\u2028二\u2029三\u0085四' },
        { id: 'b', name: 'x\r\ny\nz' },
        { id: '😀é', name: '', value: null },
        { id: 'c', name: '𠮷'.repeat(5), value: -1.5e-7 },
    ]
    let buf = Buffer.from(rows.map((v) => JSON.stringify(v)).join('\n') + '\n', 'utf8')

    it('P1、P2 於任一位元組位置切成兩塊、及每塊1至7位元組, 結果皆與原列相同', async function() {
        assert.ok(buf.includes(Buffer.from('\u2028', 'utf8')), '測試資料須含未跳脫之U+2028')
        for (let i = 0; i <= buf.length; i++) {
            assert.deepStrictEqual(await parseRows([buf.subarray(0, i), buf.subarray(i)]), rows, `切於${i}`)
        }
        for (let n = 1; n <= 7; n++) {
            let cs = []
            for (let i = 0; i < buf.length; i += n) {
                cs.push(buf.subarray(i, i + n))
            }
            assert.deepStrictEqual(await parseRows(cs), rows, `每塊${n}位元組`)
        }
    })

    it('P3 最後一行可無換行; 沒有內容為0列', async function() {
        assert.deepStrictEqual(await parseRows([buf.subarray(0, buf.length - 1)]), rows)
        assert.deepStrictEqual(await parseRows([]), [])
        assert.deepStrictEqual(await parseRows([Buffer.alloc(0)]), [])
    })

    it('P3 空行、不完整與非JSON之行拋錯, 不略過', async function() {
        for (let t of ['\n', '{"id":1}\n\n', '{"id":1}\n\n{"id":2}\n', '{"id":1}\n{"id":', '{"id":1}\nabc\n', '{"id":1}{"id":2}\n']) {
            await assert.rejects(parseRows([Buffer.from(t, 'utf8')]), SyntaxError, JSON.stringify(t))
        }
    })

    it('P3 合法JSON而非物件之行拋錯, 不當成一列', async function() {
        for (let t of ['null', '5', '"x"', 'true', '[]', '[{"id":1}]']) {
            await assert.rejects(parseRows([Buffer.from(`${t}\n`, 'utf8')]), Error, t)
            await assert.rejects(parseRows([Buffer.from(`{"id":1}\n${t}\n{"id":2}\n`, 'utf8')]), Error, t)
            await assert.rejects(parseRows([Buffer.from(`{"id":1}\n${t}`, 'utf8')]), Error, t)
        }
        assert.deepStrictEqual(await parseRows([Buffer.from('{}\n', 'utf8')]), [{}], '對照: 沒有欄位之物件仍為一列')
    })

    it('P5 含非合法UTF-8位元組之行拋錯; 內容本即為U+FFFD者照原樣取得', async function() {
        let bads = [
            [0xFF],
            [0x80],
            [0xC0, 0x80], //過長編碼
            [0xE6, 0xB8], //三位元組字元缺最後一個
            [0xED, 0xA0, 0x80], //孤立代理
            [0xF4, 0x90, 0x80, 0x80], //超過U+10FFFF
        ]
        for (let b of bads) {
            let line = Buffer.concat([Buffer.from('{"id":"'), Buffer.from(b), Buffer.from('"}\n')])
            await assert.rejects(parseRows([line]), Error, b.join(','))
            await assert.rejects(parseRows([Buffer.from('{"id":"a"}\n'), line.subarray(0, 8), line.subarray(8)]), Error, b.join(','))
        }
        assert.deepStrictEqual(await parseRows([Buffer.from('{"id":"\uFFFD"}\n', 'utf8')]), [{ id: '\uFFFD' }])
    })

    it('P4 內容總長超過單一字串之長度上限: 全部列皆讀得', async function() {
        //每列以JSON容許之空白墊長, 令總長超過上限而解析結果很小
        let line = Buffer.from(`{"id":"a"${' '.repeat(4 * 1024 * 1024)}}\n`, 'utf8')
        let n = Math.ceil(constants.MAX_STRING_LENGTH / line.length) + 1
        assert.ok(n * line.length > constants.MAX_STRING_LENGTH)
        let gen = function*() {
            for (let i = 0; i < n; i++) {
                yield line
            }
        }
        let r = await parseRows(gen())
        assert.strictEqual(r.length, n)
        assert.ok(r.every((v) => v.id === 'a' && Object.keys(v).length === 1))
    })

})
