import assert from 'assert/strict'
import { importSrc } from './tools/srcDir.mjs'
import { mkStubInst, DataTypes } from './tools/stubInst.mjs'


//spec: sgud/rule/rulebook_io.md 之 R-OPTVAL-01(選項之無效值視為未給)
//  O1 opt.modelType只收js、json(完全相符), 其餘用js: 由實際尋找之檔名觀察
//  O2 save之option.autoInsert非布林值者用預設true; 為false者不插入; 讀取即拋錯者整批reject固定詞彙
//  O3 insert、insertBulk、save、del於無資料(空陣列、空物件、非物件)時亦先讀取全部選項: 讀取即拋錯者與有資料時同樣reject固定詞彙並發出一次error事件(R-READABLE); 選項可讀者維持回空結果
//  (opt.queryTimeoutMs之有效值見unit-jet-io, 預設值見unit-locked)


describe('unit-options', function() {

    let WOrmMdb = null

    before(async function() {
        WOrmMdb = (await importSrc('WOrmMdb.mjs')).default
    })

    let types = [['json', 'json'], ['js', 'js'], [undefined, 'js'], ['', 'js'], [null, 'js'], [5, 'js'], ['JSON', 'js'], ['jsonn', 'js'], ['mjs', 'js'], [' json', 'js'], [['json'], 'js'], ['../x', 'js']]
    for (let [v, ext] of types) {
        it(`O1 modelType ${JSON.stringify(v)}: 尋找之檔為.${ext}`, async function() {
            let w = WOrmMdb({ url: 'mdb://:', cl: 'no_such_model', fdModels: './test/assets/models', modelType: v })
            let si = await w.init()
            assert.strictEqual(si.err, `can not import model: no_such_model, need to use genModelsByDB, genModelsByTabs or create no_such_model.${ext}`)
            await si.close()
        })
    }

    let save = async (option) => {
        let w = WOrmMdb({ url: 'mdb://:', cl: 'users' })
        let { inst, cmds } = mkStubInst({ id: DataTypes.STRING, name: DataTypes.STRING }, (c) => c.type === 'query' ? { ok: true, rows: [] } : { ok: true, n: 1 })
        let r = await w.save({ id: 'a', name: 'x' }, Object.defineProperties({ instance: inst }, Object.getOwnPropertyDescriptors(option)))
        return [r, cmds.filter((c) => c.type !== 'query').length]
    }
    for (let v of [undefined, true, null, 0, '', 'false', 1, {}, []]) {
        it(`O2 autoInsert ${JSON.stringify(v)}: 主鍵不存在者插入`, async function() {
            assert.deepStrictEqual(await save({ autoInsert: v }), [[{ n: 1, nInserted: 1, nModified: 0, ok: 1 }], 1])
        })
    }
    it('O2 未給autoInsert: 主鍵不存在者插入', async function() {
        assert.deepStrictEqual(await save({}), [[{ n: 1, nInserted: 1, nModified: 0, ok: 1 }], 1])
    })
    it('O2 autoInsert false: 不插入(對照)', async function() {
        assert.deepStrictEqual(await save({ autoInsert: false }), [[{ n: 0, nInserted: 0, nModified: 0, ok: 1 }], 0])
    })
    let throwing = (k) => Object.defineProperty({}, k, {
        get() {
            throw new Error('secret')
        },
        enumerable: true,
    })
    let revoked = () => {
        let { proxy, revoke } = Proxy.revocable({}, {})
        revoke()
        return proxy
    }
    let optsOf = {
        insert: ['instance', 'returnList'],
        insertBulk: ['instance'],
        save: ['instance', 'autoInsert'],
        del: ['instance'],
    }
    let datas = [['空陣列', () => []], ['空物件', () => ({})], ['非物件', () => 5], ['null', () => null], ['對照: 有資料', () => [{ id: 'a' }]]]
    for (let [mode, ks] of Object.entries(optsOf)) {
        for (let [nm, mkData] of datas) {
            it(`O3 ${mode}, ${nm}: 選項讀取即拋錯者reject固定詞彙, 發出一次error事件且data為null, 不發change`, async function() {
                for (let useStable of [true, false]) {
                    for (let [opt, msg] of [...ks.map((k) => [throwing(k), `invalid option.${k}: must be a readable value`]), [revoked(), 'invalid option: must be a readable value']]) {
                        let w = WOrmMdb({ url: 'mdb://:', cl: 'users', useStable })
                        let evs = []
                        w.on('error', (...a) => evs.push(['error', ...a]))
                        w.on('change', (...a) => evs.push(['change', ...a]))
                        let r = await w[mode](mkData(), opt).then((res) => ({ res }), (err) => ({ err }))
                        assert.strictEqual(r.err instanceof Error ? r.err.message : JSON.stringify(r), msg)
                        assert.deepStrictEqual(evs, [['error', mode, null, msg]])
                    }
                }
            })
        }
    }
    it('O3 對照: 無資料而選項可讀者回空結果, 不發事件, 不初始化', async function() {
        let w = WOrmMdb({ url: 'mdb://:', cl: 'no_such_model' })
        let evs = []
        w.on('error', (...a) => evs.push(a))
        w.on('change', (...a) => evs.push(a))
        for (let d of [[], {}, 5, null]) {
            assert.deepStrictEqual(await w.insert(d), { n: 0, nInserted: 0, ok: 1 })
            assert.deepStrictEqual(await w.insert(d, { returnList: true }), [])
            assert.deepStrictEqual(await w.insertBulk(d), { n: 0, nInserted: 0, ok: 1 })
            assert.deepStrictEqual(await w.save(d, { autoInsert: false }), [])
            assert.deepStrictEqual(await w.del(d), [])
        }
        assert.deepStrictEqual(evs, [])
    })

    it('O2 autoInsert讀取即拋錯: 固定詞彙', async function() {
        await assert.rejects(save({
            get autoInsert() {
                throw new Error('x')
            },
        }), { message: 'invalid option.autoInsert: must be a readable value' })
    })

})
