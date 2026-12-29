import { execFile } from 'child_process'
import assert from 'assert/strict'
import { importSrc } from './tools/srcDir.mjs'
import { mkStubInst, DataTypes } from './tools/stubInst.mjs'


//spec: sgud/rule/rulebook_evt.md 之 R-EVSEND-01(change、error之派發)
//  E1 每個監聽函數都被呼叫, 不因前者同步拋錯而中止; 引數與次數同未出錯時; once者只被呼叫一次
//  E2 同步拋錯與回傳之原生Promise被拒絕者, 各輸出一次診斷(change handler threw、error handler threw, 摘要為mode與errType), 不成為未處理之拒絕
//  E3 操作之結果與送出之語句不受影響(含逐筆發送者); 沒有監聽函數者不輸出
//  E4 監聽函數內呼叫本套件之函數而不等待者, 可正常完成
//情境於子行程執行(test/tools/evtScenario.mjs), 以process.on('unhandledRejection')計數


describe('unit-evthandler', function() {

    let res = null

    before(async function() {
        let out = await new Promise((resolve, reject) => {
            execFile(process.execPath, ['./test/tools/evtScenario.mjs'], { windowsHide: true, timeout: 60000, maxBuffer: 5e7 }, (err, stdout, stderr) => {
                if (err) {
                    reject(new Error(`${err.message}\n${stderr}`))
                    return
                }
                resolve(stdout)
            })
        })
        res = JSON.parse(out.split('\n').find((v) => v.startsWith('RESULT ')).slice(7))
    })

    it('E2 全部情境結束後, 未處理之拒絕為0', function() {
        assert.equal(res.cases.length, 140)
        assert.equal(res.nUnhandled, 0)
    })

    it('E3 操作之結果與送出之語句同沒有監聽函數時, 沒有監聽函數者不輸出', function() {
        for (let c of res.cases) {
            assert.deepEqual(c.r, c.base, c.name)
            assert.deepEqual(c.baseLogs, [], c.name)
        }
        //前提: 各操作別皆有成功或失敗之結果
        assert.deepEqual([...new Set(res.cases.filter((c) => c.ev === 'change').map((c) => Object.keys(c.base.r).join()))], ['v'])
        assert.deepEqual(res.cases.filter((c) => c.name.includes('整批錯誤') && c.base.r.err === undefined).map((c) => c.name), [])
    })

    it('E1 每個監聽函數都被呼叫, 所得之引數相同; once者只被呼叫一次', function() {
        for (let c of res.cases) {
            let nOn = c.name.startsWith('save之') || c.name.startsWith('del之') ? 2 : 1 //逐筆發送者各兩次
            c.got.forEach((g, i) => {
                assert.equal(g.length, c.kinds[i][0] === 'once' ? 1 : nOn, `${c.name}, 第${i + 1}個`)
                assert.deepEqual(g, c.got[0].slice(0, g.length), c.name)
            })
        }
    })

    it('E2 每次出錯各輸出一次診斷, 標籤與摘要固定, 細節為所拋之錯誤', function() {
        for (let c of res.cases) {
            let nBad = c.kinds.reduce((n, [, k], i) => n + (k === 'bad' ? c.got[i].length : 0), 0)
            let own = c.logs.filter((v) => v[1].mode === c.mode)
            assert.equal(own.length, nBad, `${c.name}: ${JSON.stringify(c.logs)}`)
            for (let [lb, safe, msg] of own) {
                assert.equal(lb, `${c.ev} handler threw`)
                assert.deepEqual(safe, { mode: c.mode, errType: 'Error' })
                assert.ok(['sync boom', 'async boom'].includes(msg), msg)
            }
        }
    })

    it('E2 預設輸出至console之去向與文字: 同步拋錯與拒絕者相同', function() {
        assert.deepEqual(res.outs, [
            ['log', 'change handler threw', { mode: 'insert', errType: 'Error' }],
            ['log', 'change handler threw', { mode: 'insert', errType: 'Error' }],
            ['log', 'error handler threw', { mode: 'select', errType: 'Error' }],
            ['log', 'error handler threw', { mode: 'select', errType: 'Error' }],
        ])
    })

    for (let useStable of [true, false]) {
        it(`E4 change之監聽函數內呼叫selectByPk而不等待(useStable為${useStable}): 操作與該查詢皆正常完成`, async function() {
            let wo = (await importSrc('WOrmMdb.mjs')).default
            let w = wo({ url: 'mdb://:', cl: 'users', useStable })
            let { inst } = mkStubInst({ id: DataTypes.STRING }, (c) => c.type === 'query' ? { ok: true, rows: [{ id: 'a' }] } : { ok: true, n: 1 })
            let pms = []
            w.on('change', () => {
                pms.push(w.selectByPk('a', { instance: inst }))
            })
            assert.deepEqual(await w.insertBulk([{ id: 'n' }], { instance: inst }), { n: 1, nInserted: 1, ok: 1 })
            assert.equal(pms.length, 1)
            assert.deepEqual(await pms[0], { id: 'a' })
        })
    }

})
