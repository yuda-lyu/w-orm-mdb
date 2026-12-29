import fs from 'fs'
import path from 'path'
import assert from 'assert/strict'
import { isWindows, setupStorage, cleanStorage, mkOpt } from './unit-setup.mjs'
import { importSrc } from './tools/srcDir.mjs'


//spec: sgud/rule/rulebook_pk.md 之 R-PKLOOSE-01(同一主鍵之各種寫法, 以真實之Jet驗證)
//  L1 寬鬆鍵涵蓋Jet視為相同之下列寫法: Jet忽略之字元(含增補平面字元)、連字與展開字、全半形、大小寫、平片假名
//  L2 同批save內為同一主鍵者, 依輸入順序生效而以最後一筆為準, 不論其寫法, 亦不論該主鍵原已存在或由同批較前者新增
//  L3 同批insert內含變體時, 啟動執行檔之次數: 寬鬆鍵涵蓋者不隨變體筆數成長, 至多約8次; 不涵蓋者每筆變體另加2次, 結果仍正確


//PAIRS, [說明, 寫法一, 寫法二, 寬鬆鍵是否涵蓋]
let PAIRS = [
    ['增補平面字元', 'a', 'a😀', true],
    ['增補平面字元於中間', 'ab', 'a\u{20000}b', true],
    ['Jet忽略之字元', 'ab', 'a\u200db', true],
    ['Jet忽略之文字', 'ab', 'a\u0e4cb', true],
    ['全半形', 'ａ', 'a', true],
    ['連字æ', 'æ', 'ae', true],
    ['連字œ', 'œ', 'oe', true],
    ['þ', 'þ', 'th', true],
    ['帶附標之連字', 'ǽ', 'áé', true],
    ['大小寫', 'Ab', 'aB', true],
    ['非ASCII大小寫', 'É', 'é', true],
    ['ß', 'ß', 'ss', true],
    ['平片假名', 'か', 'カ', true],
    ['尾端空白', 'a', 'a  ', true],
    ['長音(重複前一字母)', 'aa', 'aー', false],
    ['不同文字', '一', '줐', false],
]


;(isWindows() ? describe : describe.skip)('unit-pkcollate 主鍵之同值寫法(真實Jet)', function() {

    this.timeout(120000)

    let wo = null
    let jetOpen = null
    let pk = null
    let fdTmp = null
    let jet = null
    let fp = null

    before(async function() {
        wo = (await importSrc('WOrmMdb.mjs')).default
        jetOpen = (await importSrc('jet.mjs')).default
        pk = await importSrc('pk.mjs')
        ;({ fdTmp, fpStorage: fp } = setupStorage('pkcollate'))
        jet = jetOpen({ path: path.resolve(fp) })
    })

    after(function() {
        cleanStorage(fdTmp)
    })

    let lit = (s) => `'${s.replaceAll('\'', '\'\'')}'`

    //isSames, 由Jet逐對判定是否相同
    let isSames = async (ps) => {
        await jet.run([{ type: 'execute', sql: 'CREATE TABLE [one] ([a] TEXT(1))', stopOnError: false }, { type: 'execute', sql: 'DELETE FROM [one]' }, { type: 'execute', sql: 'INSERT INTO [one] ([a]) VALUES (\'x\')' }])
        let r = await jet.run(ps.map(([a, b]) => ({ type: 'query', sql: `SELECT IIF(${lit(a)} = ${lit(b)}, 1, 0) AS [r] FROM [one]` })))
        assert.ok(r.ok, r.error)
        return r.results.map((v) => v.rows[0].r === 1)
    }

    it('L1 前提: 各對於Jet皆為同一主鍵; 寬鬆鍵涵蓋與否同所列', async function() {
        assert.deepEqual(await isSames(PAIRS.map((v) => [v[1], v[2]])), PAIRS.map(() => true))
        for (let [t, a, b, isLoose] of PAIRS) {
            assert.equal(pk.kLoose(a) === pk.kLoose(b), isLoose, t)
        }
    })

    it('L1 Jet忽略之字元: 表內各區段之首末字元皆被忽略, 其鄰者皆不被忽略', async function() {
        let { RANGES_IGN } = await importSrc('jetIgn.mjs')
        let isIn = (c) => RANGES_IGN.some(([a, b]) => c >= a && c <= b)
        let cs = new Set()
        for (let [a, b] of RANGES_IGN) {
            assert.ok(a <= b)
            for (let c of [a, b, Math.floor((a + b) / 2), a - 1, b + 1]) {
                if (c > 0 && c <= 0xffff && (c < 0xd800 || c > 0xdfff)) {
                    cs.add(c)
                }
            }
        }
        cs = [...cs]
        assert.ok(cs.length > 700, String(cs.length))
        let rs = await isSames(cs.map((c) => ['ab', `a${String.fromCharCode(c)}b`]))
        assert.deepEqual(cs.filter((c, i) => rs[i] !== isIn(c)).map((c) => c.toString(16)), [])
        assert.deepEqual(cs.filter((c) => isIn(c) !== (pk.kLoose(`a${String.fromCharCode(c)}b`) === 'ab')).map((c) => c.toString(16)), [])
    })

    for (let isExist of [true, false]) {
        for (let autoInsert of [true, false]) {
            if (!isExist && !autoInsert) {
                continue
            }
            it(`L2 save同批之兩種寫法, 後者改回原值(${isExist ? '主鍵已存在' : '主鍵由較前者新增'}, autoInsert為${autoInsert}): 以最後一筆為準`, async function() {
                for (let [t, a, b] of PAIRS) {
                    for (let [k1, k2] of [[a, b], [b, a]]) {
                        let w = wo(mkOpt(fp))
                        await w.delAll()
                        if (isExist) {
                            await w.insert({ id: a, name: 'v0' })
                        }
                        let rs = await w.save([{ id: k1, name: 'v1' }, { id: k2, name: 'v0' }], { autoInsert })
                        assert.deepEqual(rs.map((v) => [v.n, v.ok, v.nInserted, v.nModified]), [isExist ? [1, 1, 0, 1] : [1, 1, 1, 0], [1, 1, 0, 1]], `${t} ${k1} ${k2}`)
                        let rows = await w.select()
                        assert.deepEqual(rows.map((v) => v.name), ['v0'], `${t} ${k1} ${k2}`)
                    }
                }
            })
        }
    }

    it('L2 對照: 同批內為不同主鍵者, 內容相同者不寫入', async function() {
        let w = wo(mkOpt(fp))
        await w.delAll()
        await w.insert([{ id: 'p', name: 'v0' }, { id: 'q', name: 'v0' }])
        let rs = await w.save([{ id: 'p', name: 'v1' }, { id: 'q', name: 'v0' }])
        assert.deepEqual(rs.map((v) => v.nModified), [1, 0])
    })

    //getRuns, 以各n組[原寫法, 變體]同批insert, 回傳啟動執行檔之次數
    let getRuns = async (ns, mkIds) => {
        let rs = []
        for (let n of ns) {
            let w = wo(mkOpt(fp))
            await w.delAll()
            let inst = await w.init()
            let nRun = 0
            let run = inst.jet.run
            let counted = {
                ...inst,
                jet: {
                    ...inst.jet,
                    run: (...a) => {
                        nRun++
                        return run(...a)
                    }
                }
            }
            let rows = []
            for (let i = 0; i < n; i++) {
                let [a, b] = mkIds(i)
                rows.push({ id: a, name: 'v1' }, { id: b, name: 'v2' })
            }
            assert.deepEqual(await w.insert(rows, { instance: counted }), { n: n * 2, nInserted: n, ok: 1 })
            assert.deepEqual((await w.select()).map((v) => v.name), rows.slice(0, n).map(() => 'v1'), '先出現者保留')
            await inst.close()
            rs.push(nRun)
        }
        return rs
    }

    it('L3 insert同批含變體: 寬鬆鍵涵蓋者, 啟動次數不隨變體筆數成長', async function() {
        let ns = await getRuns([2, 12], (i) => [`k${i}`, `k${i}${['😀', '\u200d', '\u0e4c'][i % 3]}`])
        assert.ok(ns[1] <= ns[0] + 1 && ns[1] <= 8, JSON.stringify(ns))
    })

    it('L3 insert同批含變體: 寬鬆鍵不涵蓋者, 結果仍正確, 每筆變體另加2次啟動', async function() {
        let ns = await getRuns([1, 4], (i) => [`${i}aa`, `${i}aー`])
        assert.deepEqual(ns, [7, 13])
    })

    it('暫存夾內只有資料庫檔', function() {
        assert.deepEqual(fs.readdirSync(fdTmp).filter((v) => !/\.(mdb|ldb)$/.test(v)), [])
    })

})
