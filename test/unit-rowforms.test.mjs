import assert from 'assert/strict'
import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import woReladb from 'w-orm-reladb/src/WOrmReladb.mjs'
import { isWindows, setupStorage, cleanStorage, mkOpt } from './unit-setup.mjs'
import { importSrc } from './tools/srcDir.mjs'
import { mkStubInst, DataTypes } from './tools/stubInst.mjs'


//spec: sgud/rule/rulebook_io.md 之 R-ROWFORM-01(寫入之欄位只取自資料列之自有可列舉屬性)
//  F1 繼承之屬性、類別之存取器、不可列舉之屬性不寫入; 自有之存取器取其值寫入; toJSON不被呼叫
//  F2 insert、insertBulk、save(更新)、save(插入)四條路徑所存者一致, 且與w-orm-reladb同
//  F3 未使用之成員不被讀取: 類別存取器拋錯者不影響寫入
//  F4 批次只有一列而該列沒有自有欄位者(欄位全在原型上、空物件等), 與同批多列時一致: 依autoGenPk補值後寫入或整批拒絕, 不得回成功零筆; del該筆ok為0
//  F5 同一物件於批次出現多次者照常處理, 每一列各自複製而不共用參照: 首筆計入, 其餘視為已存在; 未帶主鍵者各自補值


const forms = {
    '繼承之屬性': (id) => Object.assign(Object.create({ name: 'inherited', value: 7 }), { id }),
    '類別之存取器': (id) => {
        class T {
            constructor() {
                this.id = id
            }

            get name() {
                return 'getter'
            }
        }
        return new T()
    },
    '類別之存取器(拋錯)': (id) => {
        class T {
            constructor() {
                this.id = id
            }

            get name() {
                throw new Error('getter called')
            }
        }
        return new T()
    },
    '自有之toJSON': (id) => ({ id, name: 'own', value: 1, toJSON: () => ({ id, name: 'json', value: 9 }) }),
    '類別之toJSON': (id) => {
        class T {
            constructor() {
                this.id = id
                this.name = 'own'
            }

            toJSON() {
                return { id, name: 'json', value: 9 }
            }
        }
        return new T()
    },
    '自有之存取器': (id) => ({
        id,
        get name() {
            return 'owngetter'
        },
    }),
    '不可列舉之屬性': (id) => Object.defineProperty({ id }, 'name', { value: 'hidden', enumerable: false }),
}

//新增之列與更新之列(原為name:old、value:5)所得之[name, value]
const wants = {
    '繼承之屬性': [[null, null], ['old', 5]],
    '類別之存取器': [[null, null], ['old', 5]],
    '類別之存取器(拋錯)': [[null, null], ['old', 5]],
    '自有之toJSON': [['own', 1], ['own', 1]],
    '類別之toJSON': [['own', null], ['own', 5]],
    '自有之存取器': [['owngetter', null], ['owngetter', 5]],
    '不可列舉之屬性': [[null, null], ['old', 5]],
}


describe('unit-rowforms F4 批次只有一列而該列沒有自有欄位', function() {

    let WOrmMdb = null

    before(async function() {
        WOrmMdb = (await importSrc('WOrmMdb.mjs')).default
    })

    class Row {
        get id() {
            throw new Error('inherited getter was read')
        }
    }
    let empties = {
        '欄位全在類別之存取器': () => new Row(),
        '欄位全在原型': () => Object.create({ id: 'k9', name: 'inherited' }),
        '自有欄位皆不可列舉': () => Object.defineProperty({}, 'id', { value: 'k9', enumerable: false }),
        '空物件': () => ({}),
        '原型為null之空物件': () => Object.create(null),
    }

    //call, 以替身實例執行一次, 回傳{res,err,evs,sqls}; 各主鍵皆不存在
    let call = async (mode, rows, ext, option = {}) => {
        let w = WOrmMdb({ url: 'mdb://:', cl: 'users', ...ext })
        let { inst, cmds } = mkStubInst({ id: DataTypes.STRING, name: DataTypes.TEXT }, (c) => c.type === 'query' ? { ok: true, count: 0, rows: [] } : { ok: true, n: 1 })
        let evs = []
        w.on('error', (mode, data, msg) => evs.push(msg))
        let r = await w[mode](rows, { instance: inst, ...option }).then((res) => ({ res, err: null }), (err) => ({ res: null, err: err.message }))
        return { ...r, evs, sqls: cmds.filter((c) => c.type !== 'query').map((c) => c.sql) }
    }

    for (let [nm, mk] of Object.entries(empties)) {
        for (let useStable of [true, false]) {

            it(`F4 ${nm}(useStable: ${useStable}): autoGenPk為true者補值後寫入一筆, 該列之結果與同批多列時相同`, async function() {
                for (let [mode, option] of [['insert', { returnList: true }], ['insert', {}], ['insertBulk', {}], ['save', {}]]) {
                    let a = await call(mode, [mk()], { useStable }, option)
                    let b = await call(mode, [mk(), { id: 'own' }], { useStable }, option)
                    assert.strictEqual(a.err, null)
                    assert.deepStrictEqual(a.evs, [])
                    assert.strictEqual(a.sqls.length, 1)
                    assert.match(a.sqls[0], /^INSERT INTO \[users\] \(\[id\]\) VALUES \('[0-9a-f-]{36}'\)$/)
                    if (Array.isArray(a.res)) {
                        assert.deepStrictEqual(a.res, b.res.slice(0, 1))
                        assert.strictEqual(a.res[0].nInserted, 1)
                    }
                    else {
                        assert.deepStrictEqual([a.res, b.res], [{ n: 1, nInserted: 1, ok: 1 }, { n: 2, nInserted: 2, ok: 1 }])
                    }
                }
            })

            it(`F4 ${nm}(useStable: ${useStable}): autoGenPk為false者整批拒絕, del該筆ok為0, 皆與同批多列時相同, 不送語句`, async function() {
                let msg = 'invalid data[0].id, autoGenPk is false'
                for (let mode of ['insert', 'insertBulk', 'save']) {
                    for (let rows of [[mk()], [mk(), { id: 'own' }]]) {
                        let r = await call(mode, rows, { useStable, autoGenPk: false })
                        assert.deepStrictEqual([r.err, r.evs, r.sqls], [msg, [msg], []], mode)
                    }
                }
                let a = await call('del', [mk()], { useStable })
                assert.deepStrictEqual([a.res, a.evs, a.sqls], [[{ n: 0, nDeleted: 0, ok: 0, err: 'invalid data[0].id' }], ['invalid data[0].id'], []])
                assert.deepStrictEqual((await call('del', [mk(), { id: 'own' }], { useStable })).res.slice(0, 1), a.res)
            })

        }
    }

    it('F4 對照: 不在陣列內之空物件、只有一個非物件元素之陣列, 仍為無資料', async function() {
        for (let d of [{}, new Row(), [], [null], [undefined], [''], [NaN], [[]]]) {
            assert.deepStrictEqual((await call('insert', d)).res, { n: 0, nInserted: 0, ok: 1 })
            assert.deepStrictEqual((await call('insertBulk', d)).res, { n: 0, nInserted: 0, ok: 1 })
            assert.deepStrictEqual((await call('save', d)).res, [])
            assert.deepStrictEqual((await call('del', d)).res, [])
        }
    })

    it('F4 對照: 只有一個內建容器之陣列, 不是一列(R-ROWSHAPE-01), 整批拒絕; del該筆ok為0', async function() {
        for (let mk of [() => new Map([['id', 'k9']]), () => Object.assign(new Set(['v']), { id: 'k9' })]) {
            for (let mode of ['insert', 'insertBulk', 'save']) {
                let r = await call(mode, [mk()], {})
                assert.deepStrictEqual([r.err, r.evs, r.sqls], ['invalid data[0]: must be an object', ['invalid data[0]: must be an object'], []], mode)
            }
            assert.deepStrictEqual((await call('del', [mk()])).res, [{ n: 0, nDeleted: 0, ok: 0, err: 'invalid data[0].id' }])
        }
    })

})


if (isWindows()) {
    describe('unit-rowforms', function() {

        this.timeout(120000)

        let ss = null
        let ws = {}

        before(async function() {
            let WOrmMdb = (await importSrc('WOrmMdb.mjs')).default
            ss = setupStorage('rowforms')
            let fdModels = './test/assets/models'
            ws.mdb = WOrmMdb(mkOpt(ss.fpStorage, { fdModels, autoGenPk: false }))
            await ws.mdb.delAll()

            //對照組: 同一份model以sqlite檔案庫執行w-orm-reladb
            let fpSqlite = path.resolve(ss.fdTmp, 'rowforms.sqlite')
            let Sequelize = createRequire(import.meta.url)('sequelize')
            let s = new Sequelize({ dialect: 'sqlite', storage: fpSqlite, logging: false })
            await s.query('CREATE TABLE users (id VARCHAR(255) PRIMARY KEY, name TEXT, value FLOAT)')
            await s.close()
            ws.reladb = woReladb({ url: 'sqlite://username:password', db: 'worm', cl: 'users', fdModels, storage: fpSqlite, autoGenPk: false })
        })

        after(function() {
            cleanStorage(ss.fdTmp)
            assert.ok(!fs.existsSync(ss.fdTmp))
        })

        for (let [nm, mk] of Object.entries(forms)) {
            for (let kind of ['mdb', 'reladb']) {
                it(`F1 F2 F3 ${nm}: 四條路徑(${kind})`, async function() {
                    let w = ws[kind]
                    let [wantNew, wantOld] = wants[nm]
                    let id = (p) => `${Object.keys(forms).indexOf(nm)}-${p}`
                    let one = { n: 1, nInserted: 1, ok: 1 }
                    assert.deepStrictEqual(await w.insert({ id: id('update'), name: 'old', value: 5 }), one)
                    assert.deepStrictEqual(await w.insert(mk(id('insert'))), one)
                    assert.deepStrictEqual(await w.insertBulk(mk(id('bulk'))), one)
                    let isSame = wantOld[0] === 'old' && wantOld[1] === 5
                    assert.deepStrictEqual(await w.save(mk(id('update'))), [{ n: 1, nInserted: 0, nModified: isSame ? 0 : 1, ok: 1 }])
                    assert.deepStrictEqual(await w.save(mk(id('save'))), [{ n: 1, nInserted: 1, nModified: 0, ok: 1 }])
                    let got = {}
                    for (let p of ['insert', 'bulk', 'save', 'update']) {
                        let r = await w.selectByPk(id(p))
                        got[p] = r === null ? null : [r.name, r.value]
                    }
                    assert.deepStrictEqual(got, { insert: wantNew, bulk: wantNew, save: wantNew, update: wantOld })
                })
            }
        }

        describe('F5 同一物件於批次出現多次', function() {

            let mkRow = (id) => ({ id, name: 'twice', value: 1, meta: { x: { y: 1 } } })

            it('insert: 首筆計入, 其餘視為已存在', async function() {
                let row = mkRow('twice-insert')
                assert.deepStrictEqual(await ws.mdb.insert([row, row], { returnList: true }), [{ n: 1, nInserted: 1, ok: 1 }, { n: 1, nInserted: 0, ok: 1 }])
                assert.deepStrictEqual(await ws.mdb.insert([row, row, row]), { n: 3, nInserted: 0, ok: 1 })
                assert.deepStrictEqual(await ws.mdb.selectByPk('twice-insert'), { id: 'twice-insert', name: 'twice', value: 1 })
                assert.deepStrictEqual(row, mkRow('twice-insert'), '呼叫端之物件不變')
            })

            it('save: 首筆插入, 其後者內容相同而不計入; 主鍵已存在而內容不同者皆計入', async function() {
                let row = mkRow('twice-save')
                assert.deepStrictEqual(await ws.mdb.save([row, row]), [{ n: 1, nInserted: 1, nModified: 0, ok: 1 }, { n: 1, nInserted: 0, nModified: 0, ok: 1 }])
                row.name = 'changed'
                assert.deepStrictEqual((await ws.mdb.save([row, row])).map((v) => [v.ok, v.nInserted, v.nModified]), [[1, 0, 1], [1, 0, 1]])
                assert.deepStrictEqual(await ws.mdb.selectByPk('twice-save'), { id: 'twice-save', name: 'changed', value: 1 })
            })

            it('del: 首筆刪除, 其餘未命中', async function() {
                let row = mkRow('twice-del')
                await ws.mdb.insert(row)
                assert.deepStrictEqual(await ws.mdb.del([row, row]), [{ n: 1, nDeleted: 1, ok: 1 }, { n: 0, nDeleted: 0, ok: 1 }])
            })

            it('insertBulk: 同批重複主鍵, 以Jet之錯誤整批拒絕而不寫入', async function() {
                let row = mkRow('twice-bulk')
                await assert.rejects(ws.mdb.insertBulk([row, row]), (err) => err instanceof Error && !(err instanceof TypeError))
                assert.strictEqual(await ws.mdb.selectByPk('twice-bulk'), null)
            })

            it('未帶主鍵而autoGenPk為true: 各列各自補值, 皆寫入', async function() {
                let WOrmMdb = (await importSrc('WOrmMdb.mjs')).default
                let w = WOrmMdb(mkOpt(ss.fpStorage, { fdModels: './test/assets/models' }))
                let row = { name: 'twice-auto' }
                assert.deepStrictEqual(await w.insert([row, row]), { n: 2, nInserted: 2, ok: 1 })
                assert.deepStrictEqual((await w.save([row, row])).map((v) => v.nInserted), [1, 1])
                assert.strictEqual(new Set((await w.select({ name: 'twice-auto' })).map((v) => v.id)).size, 4)
                assert.deepStrictEqual(row, { name: 'twice-auto' })
            })

            it('無法複製之自訂標籤物件(標籤為自有而不可寫): 不寫入呼叫端之物件, 凍結者亦照常處理', async function() {
                let WOrmMdb = (await importSrc('WOrmMdb.mjs')).default
                let w = WOrmMdb({ url: 'mdb://:', cl: 'users' })
                let { inst } = mkStubInst({ id: DataTypes.STRING, name: DataTypes.TEXT }, (c) => c.type === 'query' ? { ok: true, count: 0, rows: [] } : { ok: true, n: 1 })
                let mk = () => Object.defineProperty({ name: 'tagged' }, Symbol.toStringTag, { value: 'Tagged' })
                for (let row of [mk(), Object.freeze(mk())]) {
                    assert.deepStrictEqual(await w.insert([row, row], { instance: inst }), { n: 2, nInserted: 2, ok: 1 })
                    assert.deepStrictEqual((await w.save([row], { instance: inst })).map((v) => v.nInserted), [1])
                    assert.deepStrictEqual(await w.del([row], { instance: inst }), [{ n: 0, nDeleted: 0, ok: 0, err: 'invalid data[0].id' }])
                    assert.deepStrictEqual(Object.getOwnPropertyNames(row), ['name'])
                }
            })

            it('change事件之各列不共用參照, 含巢狀之值', async function() {
                let WOrmMdb = (await importSrc('WOrmMdb.mjs')).default
                let w = WOrmMdb({ url: 'mdb://:', cl: 'users' })
                let { inst } = mkStubInst({ id: DataTypes.STRING }, (c) => c.type === 'query' ? { ok: true, count: 0, rows: [] } : { ok: true, n: 1 })
                for (let mode of ['insert', 'insertBulk', 'save', 'del']) {
                    let row = mkRow('k')
                    let got = null
                    let fn = (m, data) => {
                        if (m === mode && data.length === 2) {
                            got = data
                        }
                    }
                    w.on('change', fn)
                    await w[mode]([row, row], { instance: inst })
                    w.removeListener('change', fn)
                    assert.ok(got[0] !== got[1] && got[0] !== row && got[1] !== row, mode)
                    assert.ok(got[0].meta !== got[1].meta && got[0].meta.x !== got[1].meta.x && got[0].meta !== row.meta, mode)
                    assert.deepStrictEqual(got[1].meta, row.meta)
                }
            })

        })

    })
}
