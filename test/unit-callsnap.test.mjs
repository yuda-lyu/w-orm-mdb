import vm from 'vm'
import assert from 'assert/strict'
import { importSrc } from './tools/srcDir.mjs'
import { mkStubInst, DataTypes } from './tools/stubInst.mjs'


//spec: sgud/rule/rulebook_evt.md(以替身取代Jet, 由送出之語句驗證寫入之內容)
//  R-CALLSNAP-01 find、selectByPk之主鍵、option於呼叫當下取快照: 呼叫後改值、刪鍵、加鍵、對$in之陣列加元素、改動Date, 皆不影響本次操作, 不論佇列是否忙碌;
//                option只複製第一層, instance為原參考; 條件不合法、選項不可讀者之通道、訊息與次序不變
//  R-OWNDATA-01  檢核只看自有可列舉之欄位: 原型上之存取器被呼叫0次, 檢核所見即寫入之值; 事件之數據亦同, 訂閱函數讀取者為undefined而不執行;
//                原型鏈上有Proxy之值不執行其陷阱, 結果同一般之值
//  R-ROWSHAPE-01 批次中有不是物件之元素者整批reject: invalid data[<索引>]: must be an object, error事件恰一次, 與autoGenPk無關, 未寫入; del維持逐筆ok為0;
//                是否為陣列只看Array.isArray: 自訂Symbol.toStringTag之物件為一列; Blob等執行環境之物件不是一列, 帶欄位者亦同
//  R-BYTES-05    緩衝區已分離, 或已縮小至容不下所指範圍者, 整批拒絕而不啟動執行檔; 來自他領域者同本領域者


let settle = (pm) => pm.then((v) => ({ v })).catch((err) => ({ err: String((err && err.message) || err) }))


describe('unit-callsnap', function() {

    let wo = null
    let attrs = { id: DataTypes.STRING, name: DataTypes.STRING, n: DataTypes.FLOAT, d: DataTypes.DATE, b: DataTypes.BLOB }

    before(async function() {
        wo = (await importSrc('WOrmMdb.mjs')).default
    })

    //mk, 一個操作物件與其替身: 資料庫內為ROWS, 新主鍵者查無
    let D1 = '2024-01-01T00:00:00'
    let ROWS = [
        { id: 'a', name: 'x', n: 1, d: D1, b: null },
        { id: 'b', name: 'y', n: 2, d: '2024-01-02T00:00:00', b: null },
        { id: 'c', name: 'z', n: 3, d: '2024-01-03T00:00:00', b: null },
    ]
    let mk = (ex = {}) => {
        let { inst, cmds } = mkStubInst(attrs, (c) => {
            if (c.type !== 'query') {
                return { ok: true, n: 1 }
            }
            if (/ AS \[v\]/.test(c.sql)) {
                return { ok: true, rows: [{ v: 'YQA=' }] } //欄位b於Jet為二進位
            }
            let m = [...c.sql.matchAll(/'([^']*)'/g)].map((v) => v[1])
            return { ok: true, rows: ROWS.filter((v) => m.length === 0 || m.includes(v.id)).map((v) => ({ ...v })) }
        })
        let w = wo({ url: 'mdb://:', cl: 'users', ...ex })
        let evs = []
        w.on('error', (mode, data, err) => evs.push(['error', mode, err]))
        let writes = () => cmds.filter((c) => c.type === 'execute').map((c) => c.sql)
        return { w, o: { instance: inst }, cmds, writes, evs }
    }


    describe('R-CALLSNAP-01 條件、主鍵與選項於呼叫當下取快照', function() {

        //FINDS, [說明, 產生條件, 呼叫後之改動, 命中之主鍵]
        let FINDS = [
            ['改值', () => ({ id: 'a' }), (f) => {
                f.id = 'b'
            }, ['a']],
            ['刪鍵', () => ({ id: 'a' }), (f) => {
                delete f.id
            }, ['a']],
            ['加鍵', () => ({}), (f) => {
                f.id = 'a'
            }, ['a', 'b', 'c']],
            ['加為不合法之鍵', () => ({ name: 'x' }), (f) => {
                f.$regex = 'x'
            }, ['a']],
            ['$in之陣列加元素', () => ({ id: { $in: ['a'] } }), (f) => {
                f.id.$in.push('b')
            }, ['a']],
            ['巢狀$or改值', () => ({ $or: [{ id: 'a' }, { n: { $gte: 3 } }] }), (f) => {
                f.$or[1].n.$gte = 0
                f.$or.push({ id: 'b' })
            }, ['a', 'c']],
            ['Date改時間', () => ({ d: { $lte: new Date(2024, 0, 1) } }), (f) => {
                f.d.$lte.setFullYear(2030)
            }, ['a']],
        ]

        for (let useStable of [true, false]) {
            for (let isBusy of [false, true]) {
                let what = `useStable為${useStable}, 佇列${isBusy ? '忙碌' : '空'}`

                //call, 忙碌者先排入一個操作而不等待
                let call = async (fn) => {
                    let m = mk({ useStable })
                    let pre = isBusy ? m.w.selectByPk('c', { ...mk().o }) : null
                    let r = await fn(m)
                    await pre
                    return { ...m, r }
                }

                for (let [t, mkFind, change, hits] of FINDS) {
                    it(`${what}: select、delAll之條件於呼叫後${t}, 命中之列依呼叫當下`, async function() {
                        let { r } = await call(({ w, o }) => {
                            let f = mkFind()
                            let pm = w.select(f, o)
                            change(f)
                            return settle(pm)
                        })
                        assert.deepEqual(r.v && r.v.map((v) => v.id).sort(), hits, r.err)
                        let m = await call(({ w, o }) => {
                            let f = mkFind()
                            let pm = w.delAll(f, o)
                            change(f)
                            return settle(pm)
                        })
                        assert.equal(m.r.err, undefined)
                        let ids = m.writes().map((s) => (s.match(/'([^']*)'/) || [])[1])
                        assert.deepEqual(ids, hits.length === ROWS.length ? [undefined] : hits)
                    })
                }

                it(`${what}: 選項於呼叫後改動, 各函數仍依呼叫當下之值`, async function() {
                    let bad = mk().o.instance
                    let run = async (fn, args, option = {}) => (await call(({ w, o }) => {
                        let op = { ...o, ...option }
                        let pm = w[fn](...args, op)
                        Object.assign(op, { instance: { ...bad, err: 'changed' }, returnList: !op.returnList, autoInsert: true })
                        return settle(pm)
                    })).r
                    assert.deepEqual((await run('select', [{ id: 'a' }])).v?.length, 1)
                    assert.deepEqual((await run('selectByPk', ['a'])).v?.name, 'x')
                    assert.deepEqual(await run('insert', [{ id: 'e1' }], { returnList: true }), { v: [{ n: 1, nInserted: 1, ok: 1 }] })
                    assert.deepEqual(await run('insertBulk', [{ id: 'e2' }]), { v: { n: 1, nInserted: 1, ok: 1 } })
                    assert.deepEqual(await run('save', [{ id: 'e3' }], { autoInsert: false }), { v: [{ n: 0, nInserted: 0, nModified: 0, ok: 1 }] })
                    assert.deepEqual(await run('del', [{ id: 'a' }]), { v: [{ n: 1, nDeleted: 1, ok: 1 }] })
                    assert.deepEqual(await run('delAll', [{ id: 'b' }]), { v: { n: 1, nDeleted: 1, ok: 1 } })
                })
            }
        }

        it('selectByPk之主鍵為物件者, 其可讀與否依呼叫當下: 其後才撤銷者回null', async function() {
            let { proxy, revoke } = Proxy.revocable({}, {})
            let { w, o, evs } = mk()
            let pm = settle(w.selectByPk(proxy, o))
            revoke()
            assert.deepEqual(await pm, { v: null })
            assert.deepEqual(evs, [])
        })

        it('條件不合法者: 訊息不變, error事件恰一次, 不送出任何語句', async function() {
            //對照案
            let FBADS = {
                '不可列舉之鍵': Object.defineProperty({ id: 'a' }, 'name', { value: 'x', enumerable: false }),
                '存取器': {
                    get id() {
                        return 'a'
                    }
                },
                '陣列之洞': { id: { $in: Array(1) } },
                'Symbol鍵': { id: 'a', [Symbol('s')]: 1 },
                '運算子': { $where: 1 },
            }
            for (let fn of ['select', 'delAll']) {
                for (let [t, f] of Object.entries(FBADS)) {
                    let { w, o, evs, cmds } = mk()
                    let r = await settle(w[fn](f, o))
                    assert.ok(/^invalid find: /.test(r.err), `${fn} ${t}: ${JSON.stringify(r)}`)
                    assert.deepEqual(evs, [['error', fn, r.err]], t)
                    assert.deepEqual(cmds, [])
                }
            }
        })

        it('選項不可讀者: 訊息與次序不變, error事件恰一次', async function() {
            //對照案
            let calls = { select: [{ $where: 1 }], selectByPk: ['a'], insert: [[5]], insertBulk: [[5]], save: [[5]], del: [[5]], delAll: [{ $where: 1 }] }
            for (let [fn, args] of Object.entries(calls)) {
                let { w, evs } = mk()
                let r = await settle(w[fn](...args, {
                    get instance() {
                        throw new Error('secret')
                    }
                }))
                assert.deepEqual(r, { err: 'invalid option.instance: must be a readable value' }, fn)
                let { proxy, revoke } = Proxy.revocable({}, {})
                revoke()
                assert.deepEqual(await settle(w[fn](...args, proxy)), { err: 'invalid option: must be a readable value' }, fn)
                assert.deepEqual(evs.map((v) => v[1]), [fn, fn])
            }
            let { w } = mk()
            assert.deepEqual(await settle(w.selectByPk(5n, {
                get instance() {
                    throw new Error('secret')
                }
            })), { v: null }, '主鍵無效者先於選項')
        })

    })


    describe('R-OWNDATA-01 檢核與寫入為同一份資料', function() {

        //mkRow, 原型上之可列舉存取器於被讀取時改寫自有欄位; hit記錄被呼叫之次數
        let mkRow = (own, to) => {
            let hit = { n: 0 }
            let proto = {}
            for (let k of ['aaa', 'zzz', 'name', 'd', 'id']) {
                if (!(k in own)) {
                    Object.defineProperty(proto, k, {
                        enumerable: true,
                        configurable: true,
                        get() {
                            hit.n++
                            Object.assign(this, to)
                            return undefined
                        },
                    })
                }
            }
            return { hit, row: Object.assign(Object.create(proto), own) }
        }

        let CASES = [
            ['日期', { id: 'n1', d: new Date(2024, 1, 29) }, { d: new Date(8.64e15) }, /2024-02-29/],
            ['主鍵', { id: 'n1', name: 'ok' }, { id: 'evil' }, /'n1'.*'ok'/],
            ['文字', { id: 'n1', name: 'ok' }, { name: 'changed' }, /'ok'/],
        ]
        for (let fn of ['insert', 'insertBulk', 'save']) {
            for (let [t, own, to, re] of CASES) {
                it(`${fn}, 原型之存取器於被讀取時改寫${t}: 被呼叫0次, 寫入所給之值`, async function() {
                    let { hit, row } = mkRow(own, to)
                    let { w, o, writes } = mk()
                    assert.equal((await settle(w[fn]([row], o))).err, undefined)
                    assert.equal(hit.n, 0)
                    assert.equal(writes().length, 1)
                    assert.match(writes()[0], re)
                    assert.doesNotMatch(writes()[0], /evil|changed/)
                })
            }

            it(`${fn}, 巢狀之類別實例: 其原型之可列舉存取器被呼叫0次`, async function() {
                let hit = 0
                let nested = Object.assign(Object.create({
                    get zz() {
                        hit++
                        this.v = 'bad\ud800'
                        return 1
                    },
                    toString() {
                        return `s:${this.v}`
                    },
                }), { v: 'ok' })
                let { w, o, writes } = mk()
                assert.equal((await settle(w[fn]([{ id: 'n1', n: nested }], o))).err, undefined) //數值欄, 文字欄者拒絕(R-VALFORM-01)
                assert.equal(hit, 0)
                assert.match(writes()[0], /'s:ok'/)
            })

            it(`${fn}, 巢狀之類別實例: 其原型之主鍵名存取器(不可列舉)被呼叫0次`, async function() {
                let hit = 0
                let proto = {
                    toString() {
                        return `s:${this.v}:${this.id}`
                    },
                }
                Object.defineProperty(proto, 'id', {
                    configurable: true,
                    get() {
                        hit++
                        return 'inner'
                    },
                })
                let nested = Object.assign(Object.create(proto), { v: 'ok' })
                let { w, o, writes } = mk()
                assert.equal((await settle(w[fn]([{ id: 'n1', n: nested }], o))).err, undefined) //數值欄, 文字欄者拒絕(R-VALFORM-01)
                assert.equal(hit, 0)
                assert.match(writes()[0], /'s:ok:undefined'/)
            })

            //Object.prototype上之存取器(如他人之擴充)對各種原型之列皆須遮蔽: 可列舉者, 與轉為文字、JSON時所讀之鍵
            for (let [t, mkRow] of [
                ['一般物件', (own) => own],
                ['類別實例', (own) => Object.assign(new (class U {})(), own)],
                ['原型以資料屬性蓋過該鍵者', (own) => Object.assign(Object.create({ zz: 1, toJSON: null }), own)],
                ['無原型物件', (own) => Object.assign(Object.create(null), own)],
            ]) {
                it(`${fn}, ${t}: Object.prototype上之存取器被呼叫0次, 訂閱函數自事件之數據讀取者為undefined`, async function() {
                    let { w, o, writes } = mk()
                    let got = []
                    w.on('change', (mode, data) => got.push([data[0].zz, data[0].toJSON, Object.keys(data[0])]))
                    let hit = 0
                    let pm = null
                    let ks = ['zz', 'toJSON']
                    try {
                        for (let k of ks) {
                            Object.defineProperty(Object.prototype, k, { // eslint-disable-line no-extend-native
                                configurable: true,
                                enumerable: k === 'zz',
                                get() {
                                    hit++
                                    return undefined
                                },
                            })
                        }
                        pm = await settle(w[fn](mkRow({ id: 'n1', name: 'ok' }), o))
                    }
                    finally {
                        for (let k of ks) {
                            delete Object.prototype[k]
                        }
                    }
                    assert.equal(pm.err, undefined)
                    assert.equal(hit, 0)
                    assert.equal(writes().length, 1)
                    assert.match(writes()[0], /'n1'.*'ok'/)
                    assert.ok(got.length > 0)
                    assert.deepEqual(got, got.map(() => [undefined, undefined, ['id', 'name']]))
                })
            }

            it(`${fn}, 巢狀之Map、Set與陣列之子類別, 其原型鏈有會拋錯之Proxy: 陷阱執行0次, 結果同一般之值(沒有可寫入之形式而拒絕, R-VALFORM-01)`, async function() {
                let hit = 0
                let trap = () => {
                    hit++
                    throw new Error('SECRET-PROTO')
                }
                let evil = (C) => {
                    class X extends C {}
                    Object.setPrototypeOf(X.prototype, new Proxy(C.prototype, { getPrototypeOf: trap, getOwnPropertyDescriptor: trap, ownKeys: trap }))
                    return X.prototype
                }
                for (let [C, mkV] of [[Map, () => new Map([['k', 1]])], [Set, () => new Set([1])], [Array, () => [1, 2]]]) {
                    let msg = `invalid data: ${C === Array ? 'an array' : 'an object'} can not be stored at [data[0].name]`
                    for (let v of [mkV(), Object.setPrototypeOf(mkV(), evil(C))]) {
                        let { w, o, writes, evs } = mk()
                        let r = await settle(w[fn]([{ id: 'n1', name: v }], o))
                        assert.equal(fn === 'save' ? r.v[0].err : r.err, msg, C.name)
                        assert.deepEqual(evs, [['error', fn, msg]], C.name)
                        assert.deepEqual(writes(), [], C.name)
                    }
                }
                assert.equal(hit, 0)
            })

            it(`${fn}, 巢狀之Map、Set與陣列, 其原型為get會拋錯之Proxy: 複製時須讀取constructor而不可讀, 整批reject固定詞彙而不轉出其文字`, async function() {
                let msg = 'invalid data: must be a readable value'
                let trap = () => {
                    throw new Error('SECRET-GET')
                }
                for (let v of [new Map([['k', 1]]), new Set([1]), [1, 2]]) {
                    let { w, o, evs, cmds } = mk()
                    let evil = Object.setPrototypeOf(v, new Proxy(Object.getPrototypeOf(v), { get: trap }))
                    assert.deepEqual(await settle(w[fn]([{ id: 'n1', name: evil }], o)), { err: msg })
                    assert.deepEqual([evs, cmds], [[['error', fn, msg]], []])
                }
            })

            it(`${fn}, 一般物件之列已是純資料而不另建物件: 自有之Symbol鍵隨change事件之數據送出`, async function() {
                let k = Symbol('s')
                let { w, o } = mk()
                let got = []
                w.on('change', (mode, data) => got.push(data))
                assert.equal((await settle(w[fn]([{ id: 'n1', name: 'ok', [k]: 5 }], o))).err, undefined)
                assert.deepEqual(got.map((v) => v[0][k]), got.map(() => 5))
                assert.ok(got.length > 0)
            })

            it(`${fn}, 未帶主鍵而原型之存取器回傳主鍵: 視為未帶, 存取器被呼叫0次`, async function() {
                //對照案
                let hit = 0
                let row = Object.assign(Object.create({
                    get id() {
                        hit++
                        return 'inherited'
                    },
                }), { name: 'ok' })
                let { w, o, writes } = mk()
                assert.equal((await settle(w[fn](row, o))).err, undefined)
                assert.equal(hit, 0)
                assert.doesNotMatch(writes()[0], /inherited/)
            })

            it(`${fn}, 自有欄位之孤立代理字元照拒(含巢狀類別實例)`, async function() {
                //對照案
                class U {
                    constructor(v) {
                        Object.assign(this, v)
                    }
                }
                let { w, o, writes } = mk()
                let r = await settle(w[fn]([new U({ id: 'n1', name: new U({ v: ['a\ud800'] }) })], o))
                assert.equal(fn === 'save' ? r.v[0].err : r.err, 'invalid data: string contains lone surrogate at [data[0].name.v[0]]')
                assert.deepEqual(writes(), [])
            })
        }

    })


    describe('R-ROWSHAPE-01 批次之形狀', function() {

        //帶欄位之執行環境物件
        let own = { id: 'n2', n: 5 }
        let HOSTS = { 'Blob': Object.assign(new Blob(['a']), own), 'File': Object.assign(new File(['a'], 'a.txt'), own), 'URL': Object.assign(new URL('http://a'), own), 'DOMException': Object.assign(new DOMException('a'), own) }
        let BADS = { 'null': null, undefined, '數字': 5, '字串': 'abc', '布林': true, '陣列': [1], '空陣列': [], '函數': () => {}, 'Map': new Map([['id', 'm']]), 'Date': new Date(), ...HOSTS }
        for (let fn of ['insert', 'insertBulk', 'save']) {
            for (let autoGenPk of [true, false]) {
                for (let [t, v] of Object.entries(BADS)) {
                    it(`${fn}(autoGenPk為${autoGenPk}), 其中一個元素為${t}: 整批reject, error事件恰一次, 不送出任何語句`, async function() {
                        let { w, o, evs, cmds } = mk({ autoGenPk })
                        let r = await settle(w[fn]([{ id: 'n1', name: 'x' }, v], o))
                        assert.deepEqual(r, { err: 'invalid data[1]: must be an object' })
                        assert.deepEqual(evs, [['error', fn, r.err]])
                        assert.deepEqual(cmds, [])
                    })
                }
            }

            it(`${fn}: 唯一元素為有內容而不是物件者整批reject, 不載入model`, async function() {
                for (let v of [5, 'abc', [1], true, ...Object.values(HOSTS)]) {
                    let { w, evs } = mk({ cl: 'none' })
                    assert.deepEqual(await settle(w[fn]([v])), { err: 'invalid data[0]: must be an object' })
                    assert.equal(evs.length, 1)
                }
            })

            it(`${fn}: 沒有數據者之處置不變`, async function() {
                //對照案
                let { w, evs } = mk({ cl: 'none' })
                let exp = fn === 'save' ? [] : { n: 0, nInserted: 0, ok: 1 }
                for (let v of [[], [null], [undefined], [''], [NaN], null, undefined, 5, 'abc', {}]) {
                    assert.deepEqual(await settle(w[fn](v)), { v: exp }, JSON.stringify(v))
                }
                assert.deepEqual(evs, [])
            })

            it(`${fn}: 單獨給予之執行環境物件, 帶欄位者亦為沒有數據`, async function() {
                for (let [t, v] of Object.entries(HOSTS)) {
                    let { w, o, evs, cmds } = mk()
                    assert.deepEqual(await settle(w[fn](v, o)), { v: fn === 'save' ? [] : { n: 0, nInserted: 0, ok: 1 } }, t)
                    assert.deepEqual([evs, cmds], [[], []], t)
                }
            })

            for (let [t, tag] of [['Array', 'Array'], ['其他文字', 'Row']]) {
                it(`${fn}: 自訂標籤為${t}之單一物件為一列`, async function() {
                    for (let isIn of [false, true]) {
                        let row = { id: 'n1', name: 'x', [Symbol.toStringTag]: tag }
                        let { w, o, writes } = mk()
                        let r = await settle(w[fn](isIn ? [row] : row, o))
                        assert.equal(r.err, undefined)
                        assert.equal(fn === 'save' ? r.v[0]?.nInserted : r.v.nInserted, 1)
                        assert.equal(writes().length, 1)
                        assert.match(writes()[0], /'n1'.*'x'/)
                    }
                })
            }
        }

        it('del: 不是物件之元素為該筆ok為0, 同批其他筆照常; 帶有主鍵名屬性之函數亦不採用', async function() {
            let { w, o, writes } = mk()
            let f = Object.assign(() => {}, { id: 'b' })
            let g = Object.assign(() => {}, { id: 'b\ud800' }) //良構檢核亦不採用
            let hosts = Object.values(HOSTS).map((v) => Object.assign(v, { id: 'b' }))
            let r = await w.del([{ id: 'a' }, null, 5, 'b', [1], f, g, ...hosts], o)
            assert.deepEqual(r.map((v) => [v.nDeleted, v.ok, v.err]), [
                [1, 1, undefined],
                ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((k) => [0, 0, `invalid data[${k}].id`]),
            ])
            assert.equal(writes().length, 1)
        })

        it('del: 自訂標籤為Array之單一物件為一列', async function() {
            let { w, o, writes } = mk()
            assert.deepEqual(await settle(w.del({ id: 'a', [Symbol.toStringTag]: 'Array' }, o)), { v: [{ n: 1, nDeleted: 1, ok: 1 }] })
            assert.equal(writes().length, 1)
        })

    })


    describe('R-BYTES-05 數據之複製', function() {

        it('緩衝區已分離者整批reject而不寫入, error事件恰一次; 於佇列中才分離者存入呼叫當下之內容', async function() {
            for (let fn of ['insert', 'insertBulk', 'save']) {
                for (let mkV of [(ab) => ab, (ab) => new Uint8Array(ab), (ab) => new DataView(ab), (ab) => Buffer.from(ab)]) {
                    let ab = new ArrayBuffer(4)
                    let b = mkV(ab)
                    structuredClone(ab, { transfer: [ab] })
                    let { w, o, evs, cmds } = mk()
                    assert.deepEqual(await settle(w[fn]({ id: 'n1', b }, o)), { err: 'invalid data: must be a readable value' })
                    assert.deepEqual(evs, [['error', fn, 'invalid data: must be a readable value']])
                    assert.deepEqual(cmds, [])
                }
                let ab = new Uint8Array([1, 2, 3]).buffer
                let { w, o, writes } = mk()
                let pm = settle(w[fn]({ id: 'n1', b: ab }, o))
                structuredClone(ab, { transfer: [ab] })
                assert.equal((await pm).err, undefined)
                assert.match(writes()[0], /0x010203/i)
            }
        })

        it('緩衝區已縮小至容不下所指範圍者, 不論欄型、不論是否以自有之buffer屬性遮蔽, 整批reject: 不載入model, 不送出任何語句(含判定欄型者), error事件恰一次', async function() {
            let msg = 'invalid data: must be a readable value'
            for (let fn of ['insert', 'insertBulk', 'save']) {
                for (let [t, mkV] of Object.entries({
                    'DataView': (ab) => new DataView(ab, 4, 4),
                    'Uint8Array': (ab) => new Uint8Array(ab, 4, 4),
                    'Buffer': (ab) => Buffer.from(ab, 4, 4),
                    '帶自有buffer屬性之Uint8Array': (ab) => Object.defineProperty(new Uint8Array(ab, 4, 4), 'buffer', { value: new ArrayBuffer(8) }),
                })) {
                    for (let put of [(b) => ({ b }), (b) => ({ name: b }), (b) => ({ name: { x: [b] } })]) {
                        let ab = new ArrayBuffer(8, { maxByteLength: 8 })
                        let v = mkV(ab)
                        ab.resize(2)
                        let { w, o, evs, cmds } = mk()
                        assert.deepEqual(await settle(w[fn]([{ id: 'n0' }, { id: 'n1', ...put(v) }], o)), { err: msg }, `${fn} ${t}`)
                        assert.deepEqual([evs, cmds], [[['error', fn, msg]], []], `${fn} ${t}`)
                        let e = mk({ cl: 'none' })
                        assert.deepEqual(await settle(e.w[fn]([{ id: 'n1', ...put(v) }])), { err: msg }, `${fn} ${t}`)
                    }
                }

                //對照案: 縮小後仍容得下者照存其現有內容
                let ab = new ArrayBuffer(8, { maxByteLength: 8 })
                new Uint8Array(ab).set([1, 2, 3, 4, 5, 6, 7, 8])
                let b = new Uint8Array(ab, 1, 2)
                ab.resize(4)
                let { w, o, writes } = mk()
                assert.equal((await settle(w[fn]({ id: 'n1', b }, o))).err, undefined)
                assert.match(writes()[0], /0x0203\b/i)
            }
        })

        it('del之數據有不能讀取之位元組值者(緩衝區已分離, 或已縮小至容不下所指範圍): 整批reject而不刪除任何一筆, error事件恰一次', async function() {
            let msg = 'invalid data: must be a readable value'
            let detached = () => {
                let v = new Uint8Array(4)
                structuredClone(v.buffer, { transfer: [v.buffer] })
                return v
            }
            let shrunk = (mkV) => {
                let ab = new ArrayBuffer(8, { maxByteLength: 8 })
                let v = mkV(ab)
                ab.resize(2)
                return v
            }
            for (let b of [detached(), shrunk((ab) => new Uint8Array(ab, 4, 4)), shrunk((ab) => Buffer.from(ab, 4, 4)), shrunk((ab) => new DataView(ab, 4, 4))]) {
                let { w, o, evs, cmds } = mk()
                assert.deepEqual(await settle(w.del([{ id: 'a' }, { id: 'b', b }], o)), { err: msg })
                assert.deepEqual([evs, cmds], [[['error', 'del', msg]], []])
            }
        })

        it('來自他領域之位元組值與Date: 送出之語句同本領域者', async function() {
            let F = {
                'ArrayBuffer': 'new Uint8Array([1, 2, 3]).buffer',
                'SharedArrayBuffer': '(() => { let s = new SharedArrayBuffer(3); new Uint8Array(s).set([1, 2, 3]); return s })()',
                'Uint8Array': 'new Uint8Array([1, 2, 3])',
                'DataView': 'new DataView(new Uint8Array([1, 2, 3]).buffer)',
            }
            for (let fn of ['insert', 'insertBulk', 'save']) {
                for (let [t, code] of Object.entries(F)) {
                    let { w, o, writes } = mk()
                    let r = await settle(w[fn]({ id: 'n1', b: vm.runInNewContext(code) }, o))
                    assert.equal(r.err, undefined, t)
                    assert.match(writes()[0], /0x010203/i, t)
                }
                let sqls = []
                for (let d of [new Date(2024, 1, 29, 3, 4, 5), vm.runInNewContext('new Date(2024, 1, 29, 3, 4, 5)')]) {
                    let { w, o, writes } = mk()
                    assert.equal((await settle(w[fn]({ id: 'n1', d }, o))).err, undefined)
                    sqls.push(writes()[0])
                }
                assert.equal(sqls[1], sqls[0])
                let { w, o } = mk()
                let r = await settle(w[fn]({ id: 'n1', d: vm.runInNewContext('new Date(NaN)') }, o))
                assert.match(r.err, /date is not a valid time/, '他領域之無效日期照拒')
            }
        })

    })

})
