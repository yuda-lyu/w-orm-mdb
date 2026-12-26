import assert from 'assert/strict'
import fs from 'fs'
import Sequelize from 'sequelize'
import { isWindows, setupStorage, cleanStorage } from './unit-setup.mjs'
import { importSrc } from './tools/srcDir.mjs'


//spec: sgud/rule/rulebook_io.md 之 R-LIFE-05(結果定案後之關閉失敗)
//  L1 各函數成功後關閉自建實例失敗: 照樣resolve原結果, 不發error事件, 每次失敗輸出一行sequelize close failed { mode, errType, errCode }
//  L2 操作失敗後關閉亦失敗: 以原錯誤reject, error事件為原錯誤
//  L3 匯入model失敗後關閉亦失敗: 訊息仍為匯入失敗者, 診斷之mode為init
//  L4 由呼叫端直接呼叫init()回傳之close者照舊reject


if (isWindows()) {
    describe('unit-close-failed', function() {

        this.timeout(120000)

        let ss = null
        let WOrmMdb = null
        let closeOri = Sequelize.prototype.close

        before(async function() {
            WOrmMdb = (await importSrc('WOrmMdb.mjs')).default
            ss = setupStorage('close-failed')
        })

        beforeEach(function() {
            Sequelize.prototype.close = async function() {
                await closeOri.call(this)
                throw Object.assign(new Error('close secret'), { code: 'ECONNRESET' })
            }
        })

        afterEach(function() {
            Sequelize.prototype.close = closeOri
        })

        after(function() {
            cleanStorage(ss.fdTmp)
        })

        let mk = (ext = {}) => {
            let logs = []
            let evs = []
            let w = WOrmMdb({
                url: 'mdb://:',
                cl: 'users',
                fdModels: './test/assets/models',
                storage: ss.fpStorage,
                funLog: (label, safe) => {
                    logs.push([label, safe])
                },
                ...ext,
            })
            w.on('error', (mode, data, msg) => {
                evs.push([mode, msg])
            })
            return { w, logs, evs }
        }
        let line = (mode) => ['sequelize close failed', { mode, errType: 'Error', errCode: 'ECONNRESET' }]

        //依序執行, 各函數成功之結果; n為關閉次數(select與帶條件之delAll另有記憶體過濾表)
        let oks = [
            ['insert', (w) => w.insert({ id: 'a', name: 'n', value: 1 }), { n: 1, nInserted: 1, ok: 1 }, 1],
            ['insertBulk', (w) => w.insertBulk([{ id: 'b' }]), { n: 1, nInserted: 1, ok: 1 }, 1],
            ['save', (w) => w.save({ id: 'a', value: 2 }), [{ n: 1, nInserted: 0, nModified: 1, ok: 1 }], 1],
            ['selectByPk', (w) => w.selectByPk('a'), { id: 'a', name: 'n', value: 2 }, 1],
            ['select', (w) => w.select({ id: 'a' }), [{ id: 'a', name: 'n', value: 2 }], 2],
            ['del', (w) => w.del({ id: 'b' }), [{ n: 1, nDeleted: 1, ok: 1 }], 1],
            ['delAll', (w) => w.delAll({ name: 'n' }), { n: 1, nDeleted: 1, ok: 1 }, 2],
        ]
        for (let [mode, fn, res, n] of oks) {
            it(`L1 ${mode}: 結果不變, 不發error事件, 診斷${n}行`, async function() {
                let { w, logs, evs } = mk()
                assert.deepStrictEqual(await fn(w), res)
                assert.deepStrictEqual(evs, [])
                assert.deepStrictEqual(logs, Array.from({ length: n }, () => line(mode)))
            })
        }

        let bads = [
            ['insert', (w) => w.insert({ id: 'a' })],
            ['insertBulk', (w) => w.insertBulk({ id: 'a' })],
            ['save', (w) => w.save({ id: 5, x: 1 })],
            ['selectByPk', (w) => w.selectByPk('a')],
            ['select', (w) => w.select()],
            ['del', (w) => w.del({ id: 'a' })],
            ['delAll', (w) => w.delAll()],
        ]
        for (let [mode, fn] of bads) {
            it(`L2 ${mode}: 以原錯誤reject`, async function() {
                let { w, logs, evs } = mk({ storage: `${ss.fdTmp}/no-such.mdb` })
                let err = null
                await fn(w).catch((e) => {
                    err = e
                })
                let msg = String((err && err.message) || err)
                assert.match(msg, /no-such\.mdb/)
                assert.deepStrictEqual(evs, [[mode, msg]])
                assert.deepStrictEqual(logs, [line(mode)])
            })
        }

        it('L3 匯入model失敗: 訊息不被關閉之錯誤取代', async function() {
            let { w, logs } = mk({ cl: 'no_such_model' })
            let si = await w.init()
            assert.strictEqual(si.err, 'can not import model: no_such_model, need to use genModelsByDB, genModelsByTabs or create no_such_model.js')
            assert.deepStrictEqual(logs, [line('init')])
            assert.ok(!fs.existsSync('./test/assets/models/no_such_model.js'))
        })

        it('L4 init()回傳之close: 照舊reject', async function() {
            let { w, logs } = mk()
            let si = await w.init()
            await assert.rejects(si.close(), { message: 'close secret' })
            assert.deepStrictEqual(logs, [])
        })

    })
}
