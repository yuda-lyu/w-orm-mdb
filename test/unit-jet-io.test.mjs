import assert from 'assert/strict'
import fs from 'fs'
import path from 'path'
import { isWindows } from './unit-setup.mjs'
import { setupFakeRoot, b64 } from './tools/fakeRoot.mjs'


//spec: sgud/rule/rulebook_io.md 之 R-ROWS、R-BATCH、R-TIMEOUT、R-TEMPFILE(執行檔之結果、時限與中介檔), 與R-INS-01之交易內查詢
//  R-BATCH-01 執行檔整批失敗而無任何逐筆結果者, 全部函數一律整批reject其原因, 不以逐筆結果回報
//  R-INS-01 多筆insert之交易成功後不再讀取任何檔案, 失敗時只讀失敗指令前一筆查詢之輸出檔
//  R-ROWS-01 查詢成功而其輸出檔不存在、讀不到、任一行非合法JSON物件(含非合法UTF-8)、或列數與執行檔回報之count不同者, 整次以固定詞彙can not read query results of connMDB.exe拒絕,
//            不回部分列亦不當成查無; 以查詢結果作判斷之函數(select、selectByPk、delAll、save之預讀、insert之核對)皆因此reject且不再往下寫入或刪除
//  R-ROWS-02 結果檔: 沒有產出者為connMDB.exe did not produce result file; 有而讀不到、非合法JSON物件(含非合法UTF-8)或形狀不是執行檔所產出者為can not read result file of connMDB.exe; 讀不到者重讀至多3次, 不重新啟動執行檔
//  R-TIMEOUT-01 每次啟動執行檔之時限為opt.queryTimeoutMs; 逾時者結束執行檔, reject訊息query timeout、code為TIMEOUT之Error, 不重試, 佇列照常處理下一個操作; 開啟重試各次分別計時
//  R-TEMPFILE-01 正常、失敗、逾時皆刪除中介檔; 刪不掉者重試, 仍刪不掉輸出一行診斷(不含路徑與內容)而不改變結果
//
//做法: 以假執行檔(test/tools/fakeConnMDB.cs)造出各種結果, 暫存資料夾指到本檔之測試資料夾故可核對中介檔有無留下


const ERR_ROWS = 'can not read query results of connMDB.exe'
const ERR_RES = 'can not read result file of connMDB.exe'
const ERR_NO_RES = 'connMDB.exe did not produce result file'

//ok, 全部成功之結果檔; q為query之結果, e為execute之結果
let ok = (...results) => {
    return { ok: true, stopped: false, rolledBack: false, openFailed: false, error: null, results }
}
let q = (count) => {
    return { ok: true, count }
}
let e = (n) => {
    return { ok: true, n }
}
let openFail = (code) => {
    return { ok: false, stopped: true, rolledBack: false, openFailed: true, error: 'open failed', results: [{ ok: false, errorCode: code, error: 'open failed' }] }
}
let dup = () => {
    return { ok: false, stopped: false, rolledBack: false, openFailed: false, error: 'duplicate values', results: [{ ok: false, errorCode: 3022, error: 'duplicate values' }] }
}


if (isWindows()) {
    describe('unit-jet-io', function() {

        this.timeout(120000)

        let fd = path.resolve('./test/temp-jet-io')
        let fdTmp = path.join(fd, 'tmp')
        let envOld = { TEMP: process.env.TEMP, TMP: process.env.TMP }
        let fake = null
        let jetOpen = null
        let jet = null
        let WOrmMdb = null

        before(async function() {
            fake = setupFakeRoot(fd)
            fs.mkdirSync(fdTmp, { recursive: true })
            process.env.TEMP = fdTmp
            process.env.TMP = fdTmp
            jetOpen = (await fake.importFake('jet.mjs')).default
            jet = jetOpen({ path: path.join(fd, 'no-such.mdb'), password: '' })
            WOrmMdb = (await fake.importFake('WOrmMdb.mjs')).default
        })

        after(function() {
            process.env.TEMP = envOld.TEMP
            process.env.TMP = envOld.TMP
            fs.rmSync(fd, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
        })

        //mk, 以假執行檔操作之實例, 收集事件與診斷
        let mk = (ext = {}) => {
            let evs = []
            let logs = []
            let w = WOrmMdb({
                url: 'mdb://username:password',
                db: 'worm',
                cl: 'users',
                fdModels: './test/assets/models',
                storage: path.join(fd, 'fake.mdb'),
                funLog: (...args) => {
                    logs.push(args)
                },
                ...ext,
            })
            w.on('error', (mode, data, msg) => {
                evs.push(['error', mode, msg])
            })
            w.on('change', (mode) => {
                evs.push(['change', mode])
            })
            return { w, evs, logs }
        }

        //left, 留在暫存資料夾之中介檔
        let left = () => {
            return fs.readdirSync(fdTmp).filter((f) => f.endsWith('.json') || f.endsWith('.jsonl'))
        }

        //withFs, 於fn執行期間以替身取代fs之一個函數
        let withFs = async (name, fun, fn) => {
            let ori = fs[name]
            fs[name] = fun(ori)
            try {
                return await fn()
            }
            finally {
                fs[name] = ori
            }
        }
        let busy = () => {
            return Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
        }

        afterEach(function() {
            for (let f of left()) {
                fs.rmSync(path.join(fdTmp, f), { force: true })
            }
        })

        describe('R-ROWS-01 查詢輸出檔', function() {

            let sql = [{ type: 'query', sql: 'SELECT * FROM t' }]

            it('對照組: 完整之輸出檔逐列還原, 含未跳脫之U+2028、U+2029與多位元組字元', async function() {
                let rows = [{ id: 'a', name: '一二\u2028三\u2029四\u0085五' }, { id: '😀', name: 'é' }]
                let text = rows.map((v) => JSON.stringify(v)).join('\n') + '\n'
                assert.ok(text.includes('\u2028'), '測試資料須含未跳脫之U+2028')
                let r = await fake.play([ok(q(2))], () => jet.run(sql), [[`out 0 ${b64(text)}`]])
                assert.strictEqual(r.err, null)
                assert.deepStrictEqual(r.res.results[0].rows, rows)
            })

            let bads = [
                ['輸出檔不存在', q(1), null],
                ['輸出檔不存在而count為0', q(0), null],
                ['最後一列只寫了一半', q(2), '{"id":"a"}\n{"id":"b'],
                ['中間一列不是JSON', q(3), '{"id":"a"}\n###\n{"id":"c"}\n'],
                ['中間有空行', q(2), '{"id":"a"}\n\n{"id":"b"}\n'],
                ['列數少於count', q(3), '{"id":"a"}\n{"id":"b"}\n'],
                ['列數多於count', q(1), '{"id":"a"}\n{"id":"b"}\n'],
                ['空檔而count不為0', q(1), ''],
                ['一列為null', q(1), 'null\n'],
                ['其中一列為null', q(2), '{"id":"a"}\nnull\n'],
                ['一列為數值', q(2), '{"id":"a"}\n5\n'],
                ['一列為字串', q(1), '"x"\n'],
                ['一列為布林', q(1), 'true\n'],
                ['一列為陣列', q(1), '[{"id":"a"}]\n'],
                ['欄位值含非合法UTF-8之位元組', q(1), Buffer.concat([Buffer.from('{"id":"a","name":"'), Buffer.from([0xFF]), Buffer.from('"}\n')])],
                ['最後一個多位元組字元被截斷', q(1), Buffer.concat([Buffer.from('{"id":"a","name":"'), Buffer.from('測').subarray(0, 2), Buffer.from('"}\n')])],
            ]
            for (let [nm, rr, text] of bads) {
                it(`${nm}: 整次reject固定詞彙, 不回部分列`, async function() {
                    let r = await fake.play([ok(rr)], () => jet.run(sql), [text === null ? null : [`out 0 ${b64(text)}`]])
                    assert.strictEqual(r.res, null)
                    assert.strictEqual(r.err, ERR_ROWS)
                    assert.strictEqual(r.n, 1, '不得重新啟動執行檔')
                })
            }

            it('同批兩個查詢只有第二個讀不完整: 仍整次reject', async function() {
                let r = await fake.play([ok(q(1), q(1))], () => jet.run([...sql, ...sql]), [[`out 0 ${b64('{"id":"a"}\n')}`]])
                assert.strictEqual(r.err, ERR_ROWS)
            })

            it('執行檔回報失敗之查詢不讀輸出檔, 逐筆結果照舊回傳', async function() {
                let rr = { ok: false, errorCode: 3078, error: 'no table' }
                let r = await fake.play([{ ...ok(rr, q(1)), ok: false, error: 'no table' }], () => jet.run([...sql, ...sql]), [[`out 1 ${b64('{"id":"a"}\n')}`]])
                assert.strictEqual(r.err, null)
                assert.deepStrictEqual(r.res.results, [rr, { ok: true, count: 1, rows: [{ id: 'a' }] }])
            })

            for (let [nBusy, want] of [[3, null], [4, ERR_ROWS]]) {
                it(`輸出檔被占用而前${nBusy}次讀不到: ${want === null ? '重讀後得到全部列' : '重讀3次後reject'}, 不重新啟動執行檔`, async function() {
                    let n = 0
                    let r = await withFs('createReadStream', (ori) => (fp, ...rest) => {
                        if (String(fp).endsWith('.jsonl') && n++ < nBusy) {
                            throw busy()
                        }
                        return ori.call(fs, fp, ...rest)
                    }, () => fake.play([ok(q(1))], () => jet.run(sql), [[`out 0 ${b64('{"id":"a"}\n')}`]]))
                    assert.strictEqual(r.err, want)
                    assert.strictEqual(r.n, 1)
                    assert.strictEqual(n, 4, '第1次加重讀3次')
                    if (want === null) {
                        assert.deepStrictEqual(r.res.results[0].rows, [{ id: 'a' }])
                    }
                })
            }

            it('對照: 欄位值本即為U+FFFD者為合法內容, 照原樣取得', async function() {
                let r = await fake.play([ok(q(1))], () => jet.run(sql), [[`out 0 ${b64('{"id":"\uFFFD"}\n')}`]])
                assert.strictEqual(r.err, null)
                assert.deepStrictEqual(r.res.results[0].rows, [{ id: '\uFFFD' }])
            })

            //各函數: 查詢結果讀不完整時reject, 且其後不再啟動執行檔(不寫入、不刪除)
            let row = { id: 'a', name: 'n', value: 1 }
            let half = `out 0 ${b64('{"id":"a","name":"x","value":1}\n{"id":"b')}`
            let bads2 = `out 0 ${b64('{"id":"a","name":"x","value":1}\nnull\n')}`
            let fns = [
                ['select', (w) => w.select(), [ok(q(2))], [[half]], 1],
                ['selectByPk', (w) => w.selectByPk('a'), [ok(q(2))], [[half]], 1],
                ['delAll', (w) => w.delAll({ name: 'x' }), [ok(q(2)), ok(e(1))], [[half]], 1],
                ['save', (w) => w.save(row), [ok(q(2)), ok(e(1))], [[half]], 1],
                ['insert', (w) => w.insert(row), [dup(), ok(q(2))], [null, [half]], 2],
                ['insert', (w) => w.insert([row, { ...row, id: 'b' }]), [ok(q(2)), ok(e(1), e(1))], [[half]], 1],
            ]
            for (let [mode, fn, lines, acts, n] of fns) {
                for (let [nm, txt] of [['最後一列只寫了一半', half], ['其中一列為null', bads2]]) {
                    it(`${mode}${lines.length > 1 && n === 1 && mode === 'insert' ? '(多筆)' : ''}, ${nm}: 整批reject並發出一次error事件, 不發change, 執行檔共啟動${n}次`, async function() {
                        let { w, evs } = mk()
                        let r = await fake.play(lines, () => fn(w), acts.map((a) => a === null ? null : [txt]))
                        assert.strictEqual(r.res, null)
                        assert.strictEqual(r.err, ERR_ROWS)
                        assert.deepStrictEqual(evs, [['error', mode, ERR_ROWS]])
                        assert.strictEqual(r.n, n, '讀不完整之後不得再寫入或刪除')
                    })
                }
            }

            it('密碼恰為固定詞彙之一部分時, 訊息仍原樣交出', async function() {
                let { w } = mk({ url: 'mdb://username:query' })
                let r = await fake.play([ok(q(1))], () => w.select())
                assert.strictEqual(r.err, ERR_ROWS)
            })

        })

        describe('R-INS-01 多筆insert之交易內查詢只於失敗時讀取', function() {

            let empty = `out 0 ${b64('')}`
            let fail = (...results) => {
                return { ok: false, stopped: true, rolledBack: true, openFailed: false, error: 'duplicate values', results: [...results, { ok: false, errorCode: 3022, error: 'duplicate values' }] }
            }
            let rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]

            //前4次: 查詢主鍵(皆不存在), 交易於b撞鍵, 再查詢與以=核對(皆不存在); 第5次為自b起先查詢主鍵之交易
            let head = [ok(q(0)), fail(e(1)), ok(q(0)), ok(q(0), q(0))]
            let acts = [[empty], null, [empty], [empty, `out 1 ${b64('')}`]]

            it('交易成功而查詢之輸出檔讀不到: 資料已寫入, 照樣resolve', async function() {
                let { w, evs } = mk()
                let r = await fake.play([...head, ok(e(1), q(0), e(1), q(0), e(1))], () => w.insert(rows), acts)
                assert.strictEqual(r.err, null)
                assert.deepStrictEqual(r.res, { n: 3, nInserted: 3, ok: 1 })
                assert.deepStrictEqual(evs, [['change', 'insert']])
                assert.deepStrictEqual(r.inputs[4].cmds.map((c) => c.type), ['execute', 'query', 'execute', 'query', 'execute'])
                assert.strictEqual(r.n, 5)
                assert.deepStrictEqual(left(), [])
            })

            it('交易失敗: 只讀失敗指令前一筆查詢之輸出檔, 查得者排除後重做', async function() {
                let { w } = mk()
                let lines = [...head, fail(e(1), q(0), e(1), q(1)), ok(q(0)), ok(e(1), q(0), e(1))]
                let r = await fake.play(lines, () => w.insert(rows, { returnList: true }), [...acts, [`out 1 ${b64('{"id":"c"}\n')}`], [empty]])
                assert.strictEqual(r.err, null)
                assert.deepStrictEqual(r.res.map((v) => v.nInserted), [1, 1, 0])
                assert.strictEqual(r.n, 7)
            })

            it('交易失敗而其前一筆查詢之輸出檔讀不到: 資料庫已回滾, 整批reject', async function() {
                let { w, evs } = mk()
                let r = await fake.play([...head, fail(e(1), q(0), e(1), q(1))], () => w.insert(rows), acts)
                assert.strictEqual(r.err, ERR_ROWS)
                assert.deepStrictEqual(evs, [['error', 'insert', ERR_ROWS]])
                assert.strictEqual(r.n, 5)
            })

        })

        describe('R-BATCH-01 執行檔整批失敗而無任何逐筆結果', function() {

            let top = { ok: false, stopped: true, rolledBack: false, openFailed: false, error: 'bad request of username:password', results: [] }
            let msg = 'bad request of ***'
            let two = [{ id: 'a', name: 'x' }, { id: 'b', name: 'y' }]
            let none = `out 0 ${b64('')}`
            let fns = [
                ['select', '', (w) => w.select(), [top], []],
                ['selectByPk', '', (w) => w.selectByPk('a'), [top], []],
                ['insert', '單筆', (w) => w.insert(two[0]), [top], []],
                ['insert', '多筆', (w) => w.insert(two), [top], []],
                ['insertBulk', '', (w) => w.insertBulk(two), [top], []],
                ['save', '預讀', (w) => w.save(two), [top], []],
                ['save', '寫入', (w) => w.save(two), [ok(q(0), q(0)), top], [[none, `out 1 ${b64('')}`]]],
                ['del', '', (w) => w.del(two), [top], []],
                ['delAll', '無條件', (w) => w.delAll(), [top], []],
                ['delAll', '有條件', (w) => w.delAll({ name: 'x' }), [top], []],
            ]
            for (let [mode, nm, fn, lines, acts] of fns) {
                it(`${mode}${nm}: reject執行檔所給之原因(遮罩後), error事件一次, 不發change, 不再啟動執行檔`, async function() {
                    let { w, evs } = mk()
                    let r = await fake.play(lines, () => fn(w), acts)
                    assert.strictEqual(r.res, null)
                    assert.strictEqual(r.err instanceof Error ? r.err.message : r.err, msg)
                    assert.deepStrictEqual(evs, [['error', mode, msg]])
                    assert.strictEqual(r.n, lines.length)
                })
            }

            it('對照: 有逐筆結果者維持逐筆回報', async function() {
                let { w } = mk()
                let bad = { ok: false, errorCode: 3464, error: 'type mismatch' }
                let r = await fake.play([{ ...ok(e(1), bad), ok: false, error: 'type mismatch' }], () => w.del(two))
                assert.deepStrictEqual(r.res, [{ n: 1, nDeleted: 1, ok: 1 }, { n: 1, nDeleted: 0, ok: 0, err: 'type mismatch' }])
            })

        })

        describe('R-ROWS-02 結果檔', function() {

            let cmds = [{ type: 'execute', sql: 'DELETE FROM t' }]

            it('沒有產出結果檔: 現有訊息', async function() {
                let r = await fake.play([ok(e(1))], () => jet.run(cmds), [['nores']])
                assert.strictEqual(r.err, ERR_NO_RES)
            })

            for (let [nm, text] of [['空檔', ''], ['只寫了一半', '{"ok":true,"resu'], ['JSON而非物件(null)', 'null'], ['JSON而非物件(陣列)', '[1]'], ['JSON而非物件(數字)', '5']]) {
                it(`結果檔為${nm}: 另一固定詞彙, 不重新啟動執行檔`, async function() {
                    let r = await fake.play([ok(e(1))], () => jet.run(cmds), [[`res ${b64(text)}`]])
                    assert.strictEqual(r.err, ERR_RES)
                    assert.strictEqual(r.n, 1)
                })
            }

            //形狀不對者: 判準為執行檔實際所產出之形狀(成功者逐筆結果與指令一一對應且皆成功; 失敗者必有失敗之一筆或錯誤文字)
            let fail1 = { ok: false, errorCode: 3078, error: 'no table' }
            let shape = (o) => {
                return { ...ok(), ...o }
            }
            let shapes = [
                ['空物件', {}],
                ['只有ok', { ok: true }],
                ['沒有ok', { error: null, results: [e(1), e(1)] }],
                ['ok非布林', shape({ ok: 1, results: [e(1), e(1)] })],
                ['results為null', shape({ results: null })],
                ['results為物件', shape({ results: { 0: e(1), 1: e(1), length: 2 } })],
                ['成功而逐筆結果少於指令數', ok(e(1))],
                ['成功而沒有逐筆結果', ok()],
                ['成功而逐筆結果多於指令數', ok(e(1), e(1), e(1))],
                ['成功而其中一筆為失敗', ok(e(1), fail1)],
                ['逐筆結果含null', ok(e(1), null)],
                ['逐筆結果含字串', shape({ ok: false, error: 'x', results: ['x'] })],
                ['逐筆結果沒有ok', ok(e(1), { n: 1 })],
                ['失敗而沒有逐筆結果, 錯誤文字為null', shape({ ok: false })],
                ['失敗而沒有逐筆結果, 錯誤文字為空字串', shape({ ok: false, error: '' })],
                ['失敗而沒有逐筆結果, 沒有錯誤文字', { ok: false, results: [] }],
                ['失敗而逐筆結果皆成功, 錯誤文字為null', shape({ ok: false, results: [e(1)] })],
                ['失敗而逐筆結果多於指令數', shape({ ok: false, error: 'x', results: [e(1), e(1), fail1] })],
            ]
            for (let [nm, o] of shapes) {
                it(`結果檔為合法JSON物件而形狀不對(${nm}): 同一固定詞彙, 不重新啟動執行檔`, async function() {
                    let r = await fake.play([ok(e(1))], () => jet.run([...cmds, ...cmds]), [[`res ${b64(JSON.stringify(o))}`]])
                    assert.strictEqual(r.res, null)
                    assert.strictEqual(r.err, ERR_RES)
                    assert.strictEqual(r.n, 1)
                })
            }

            it('錯誤文字含非合法UTF-8之位元組: 同一固定詞彙', async function() {
                let buf = Buffer.concat([Buffer.from('{"ok":false,"error":"'), Buffer.from([0xC0, 0x80]), Buffer.from('","results":[]}')])
                let r = await fake.play([ok(e(1))], () => jet.run(cmds), [[`res ${b64(buf)}`]])
                assert.strictEqual(r.err, ERR_RES)
                assert.strictEqual(r.n, 1)
            })

            //執行檔實際所產出之各種形狀(以真執行檔逐一取得)皆不得誤拒
            let two = [...cmds, ...cmds]
            let stop = (o) => {
                return shape({ ok: false, stopped: true, error: 'x', ...o })
            }
            let reals = [
                ['全部成功', ok(e(1), e(0)), two],
                ['沒有指令', ok(), []],
                ['逐筆獨立而一筆失敗', shape({ ok: false, error: 'no table', results: [fail1, e(1)] }), two],
                ['逐筆獨立而全部失敗', shape({ ok: false, error: 'no table', results: [fail1, fail1] }), two],
                ['首錯即停', stop({ results: [fail1] }), two],
                ['交易於末筆失敗而回滾', stop({ rolledBack: true, results: [e(1), fail1] }), two],
                ['交易提交失敗, 逐筆皆成功而只有整批之錯誤文字', stop({ results: [e(1), e(1)] }), two],
                ['指令不完整, 其前逐筆皆成功而只有整批之錯誤文字', stop({ stopped: false, results: [e(1)] }), two],
                ['請求檔讀不到, 沒有逐筆結果而有錯誤文字', stop({ results: [] }), two],
                ['永久性開啟失敗', openFail(3024), two],
                ['失敗之錯誤文字為空字串', stop({ error: '', results: [{ ok: false, errorCode: 0, error: '' }] }), two],
            ]
            for (let [nm, o, cs] of reals) {
                it(`對照: ${nm}, 照原樣回傳`, async function() {
                    let r = await fake.play([o], () => jet.run(cs))
                    assert.strictEqual(r.err, null)
                    assert.deepStrictEqual(r.res, o)
                    assert.strictEqual(r.n, 1)
                })
            }

            for (let [mode, fn] of [
                ['select', (w) => w.select()],
                ['selectByPk', (w) => w.selectByPk('a')],
                ['insert', (w) => w.insert({ id: 'a' })],
                ['insert', (w) => w.insert([{ id: 'a' }, { id: 'b' }])],
                ['insertBulk', (w) => w.insertBulk([{ id: 'a' }, { id: 'b' }])],
                ['save', (w) => w.save([{ id: 'a' }, { id: 'b' }])],
                ['del', (w) => w.del([{ id: 'a' }, { id: 'b' }])],
                ['delAll', (w) => w.delAll()],
                ['delAll', (w) => w.delAll({ name: 'x' })],
            ]) {
                it(`${mode}: 結果檔為空物件或成功而沒有逐筆結果者, 整批reject該固定詞彙並發出一次error事件, 不再啟動執行檔`, async function() {
                    for (let o of [{}, { ok: true }, ok(), { ok: false, results: [] }]) {
                        let { w, evs } = mk()
                        let r = await fake.play([o], () => fn(w))
                        assert.strictEqual(r.res, null, JSON.stringify(o))
                        assert.strictEqual(r.err, ERR_RES, JSON.stringify(o))
                        assert.deepStrictEqual(evs, [['error', mode, ERR_RES]])
                        assert.strictEqual(r.n, 1)
                    }
                })
            }

            for (let [nBusy, want] of [[3, null], [4, ERR_RES]]) {
                it(`結果檔被占用而前${nBusy}次讀不到: ${want === null ? '重讀後成功' : '重讀3次後reject'}, 不重新啟動執行檔`, async function() {
                    let n = 0
                    let r = await withFs('readFileSync', (ori) => (fp, ...rest) => {
                        if (String(fp).endsWith('_res.json') && n++ < nBusy) {
                            throw busy()
                        }
                        return ori.call(fs, fp, ...rest)
                    }, () => fake.play([ok(e(1))], () => jet.run(cmds)))
                    assert.strictEqual(r.err, want)
                    assert.strictEqual(r.n, 1)
                    assert.strictEqual(n, 4, '第1次加重讀3次')
                })
            }

            it('寫入函數: 整批reject該固定詞彙, 不重試', async function() {
                let { w, evs } = mk({ url: 'mdb://username:result' })
                let r = await fake.play([ok(e(1))], () => w.insert({ id: 'a' }), [[`res ${b64('{')}`]])
                assert.strictEqual(r.err, ERR_RES, '固定詞彙不受遮罩影響')
                assert.deepStrictEqual(evs, [['error', 'insert', ERR_RES]])
                assert.strictEqual(r.n, 1)
            })

        })

        describe('R-TIMEOUT-01 執行時限', function() {

            let isAlive = (pid) => {
                try {
                    process.kill(pid, 0)
                    return true
                }
                catch (err) {
                    return false
                }
            }

            it('逾時: 結束執行檔, reject訊息query timeout且code為TIMEOUT之Error, 不重試, 不發change; 同一實例之下一個操作照常', async function() {
                let { w, evs } = mk({ queryTimeoutMs: 5000 })
                let t0 = Date.now()
                let pmNext = null
                let r = await fake.play([ok(e(1))], () => {
                    let pm = w.insert({ id: 'a' })
                    pmNext = w.del({ id: true }) //逾時期間已排入佇列之下一個操作(主鍵無效, 不啟動執行檔)
                    return pm
                }, [['sleep 60000']])
                assert.ok(Date.now() - t0 < 50000, '不得等到執行檔自行結束')
                assert.ok(r.err instanceof Error)
                assert.strictEqual(r.err.message, 'query timeout')
                assert.strictEqual(r.err.code, 'TIMEOUT')
                assert.deepStrictEqual(evs[0], ['error', 'insert', 'query timeout'])
                assert.ok(!evs.some((v) => v[0] === 'change' && v[1] === 'insert'))
                assert.strictEqual(r.n, 1, '不得自動重試')
                assert.ok(r.pid > 0 && !isAlive(r.pid), '執行檔須已結束')
                assert.deepStrictEqual(left(), [], '逾時亦刪除中介檔')
                assert.deepStrictEqual((await pmNext).map((v) => v.ok), [0])
                let r2 = await fake.play([ok(q(1))], () => w.selectByPk('a'), [[`out 0 ${b64('{"id":"a"}\n')}`]])
                assert.deepStrictEqual(r2.res, { id: 'a' }, '佇列照常處理下一個操作')
            })

            it('開啟失敗而重試者各次分別計時: 兩次合計超過時限而各次未超過時不逾時', async function() {
                let j = jetOpen({ path: 'x.mdb', password: '' }, { timeoutMs: 8000 })
                let r = await fake.play([openFail(3734), ok(e(1))], () => j.run([{ type: 'execute', sql: 'x' }]), [['sleep 5000'], ['sleep 5000']])
                assert.strictEqual(r.err, null)
                assert.strictEqual(r.n, 2)
            })

            it('opt.queryTimeoutMs可為數字字串', async function() {
                let { w } = mk({ queryTimeoutMs: '4000' })
                let r = await fake.play([ok(q(0))], () => w.selectByPk('a'), [['sleep 60000']])
                assert.strictEqual(r.err.code, 'TIMEOUT')
            })

            it('無效值(0、負數、小數、null、布林、文字、超過計時器上限)視為未給而用預設, 不以該值計時', async function() {
                for (let v of [0, -1, 1.5, null, true, 'abc', 2147483648, Infinity]) {
                    let { w } = mk({ queryTimeoutMs: v })
                    let r = await fake.play([ok(q(0))], () => w.selectByPk('a'), [['sleep 50', 'out 0 ']])
                    assert.strictEqual(r.err, null, `${String(v)}: ${r.err}`)
                    assert.strictEqual(r.res, null)
                }
            })

            it('讀取即拋錯者建構時拋出固定詞彙', function() {
                let o = {
                    get queryTimeoutMs() {
                        throw new Error('secret')
                    }
                }
                assert.throws(() => WOrmMdb(o), { message: 'invalid opt.queryTimeoutMs: must be a readable value' })
                let pr = Proxy.revocable({}, {})
                pr.revoke()
                assert.throws(() => WOrmMdb({ queryTimeoutMs: pr.proxy }), { message: 'invalid opt.queryTimeoutMs: must be a readable value' })
            })

        })

        describe('R-TEMPFILE-01 中介檔', function() {

            it('正常與各種失敗之後皆不留中介檔; 執行期間之輸入檔確曾寫於暫存資料夾(對照)', async function() {
                let { w } = mk()
                let seen = 0
                let count = (ori) => (fp, ...rest) => {
                    if (path.dirname(String(fp)) === fdTmp) {
                        seen++
                    }
                    return ori.call(fs, fp, ...rest)
                }
                let one = async (lines, acts, fn) => {
                    await withFs('writeFileSync', count, () => fake.play(lines, fn, acts))
                    assert.deepStrictEqual(left(), [])
                }
                await one([ok(q(1))], [[`out 0 ${b64('{"id":"a"}\n')}`]], () => w.selectByPk('a'))
                await one([ok(q(2))], [[`out 0 ${b64('{"id":"a"}\n')}`]], () => w.selectByPk('a'))
                await one([ok(q(1))], [['nores', `out 0 ${b64('{"id":"a"}\n')}`]], () => w.selectByPk('a'))
                await one([ok(q(1))], [[`res ${b64('{')}`, `out 0 ${b64('{"id":"a"}\n')}`]], () => w.selectByPk('a'))
                await one([openFail(3024)], [], () => w.selectByPk('a'))
                assert.strictEqual(seen, 5)
            })

            it('暫時刪不掉者重試後刪除, 不輸出診斷', async function() {
                let { w, logs } = mk()
                let n = 0
                let r = await withFs('unlinkSync', (ori) => (fp, ...rest) => {
                    if (String(fp).endsWith('_in.json') && n++ < 3) {
                        throw busy()
                    }
                    return ori.call(fs, fp, ...rest)
                }, () => fake.play([ok(e(1))], () => w.insert({ id: 'a' })))
                assert.strictEqual(r.err, null)
                assert.strictEqual(n, 4)
                assert.deepStrictEqual(left(), [])
                assert.deepStrictEqual(logs, [])
            })

            it('仍刪不掉者: 結果不變(成功照樣resolve、失敗照樣以原錯誤reject), 輸出一行診斷且不含路徑與內容', async function() {
                let never = (ori) => (fp, ...rest) => {
                    if (String(fp).endsWith('.json')) {
                        throw busy()
                    }
                    return ori.call(fs, fp, ...rest)
                }
                let { w, logs } = mk({ url: 'mdb://username:password', useEncryption: true })
                let r = await withFs('unlinkSync', never, () => fake.play([ok(e(1))], () => w.insert({ id: 'a' })))
                assert.strictEqual(r.err, null)
                assert.deepStrictEqual(r.res, { n: 1, nInserted: 1, ok: 1 })
                assert.deepStrictEqual(logs, [['delete temporary files failed', { errType: 'Error', errCode: 'EBUSY' }]])
                logs.length = 0
                r = await withFs('unlinkSync', never, () => fake.play([ok(e(1))], () => w.insert({ id: 'a' }), [['nores']]))
                assert.strictEqual(r.err, ERR_NO_RES)
                assert.strictEqual(logs.length, 1)
            })

        })

    })
}
