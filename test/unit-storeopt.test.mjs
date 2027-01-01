import assert from 'assert/strict'
import fs from 'fs'
import path from 'path'
import { pathToFileURL } from 'url'
import { getSrcDir, importSrc } from './tools/srcDir.mjs'
import { badVals, badOpts, locNames, runCode, rootOf } from './tools/storeOptCases.mjs'


//spec: sgud/rule/rulebook_io.md 之 R-STOREOPT-01(決定儲存位置之設定; 統一規格T14)
//  規則1 opt與五鍵(url、db、cl、storage、fdModels)為undefined、null者為未給, 取預設
//  規則2 五鍵給了而不是有內容之字串者, 建構時同步拋invalid opt.<鍵>: must be a non-empty string
//  規則3 opt給了而不是物件者拋invalid opt: must be an object; 類別實例、無原型物件等照收, 繼承之鍵照讀
//  規則4 先於任何檔案與資料夾; 訊息為固定詞彙(逐案比對全文, 故不含所給之值); 不改寫呼叫端之opt
//  規則5 不可讀者先報, 其後依db、cl、url、storage、fdModels、pk之序, 再後為opt.url之解析; 每鍵只讀一次
//  規則6 storage、fdModels之任一段以點結尾者拋must not end with a dot; url、db、cl不套
//  規則7 storage之檔名以半形空白結尾者拋must not end with a space; 資料夾之名稱照收, fdModels不套
//  規則8 file:開頭之storage於本套件為一般路徑, 照套規則6、7
//  規則9 genModelsByTabs之fd同opt.fdModels, 訊息以invalid fd: 開頭, 未給者為./models, 不寫任何檔
//  規則10 其餘鍵給了而型別不符者仍忽略並用預設
//  規則11 storage、fdModels於建構時解析為絕對路徑: 其後改變工作目錄不影響所用之檔案與資料夾
//  規則12 storage解析成絕對路徑後含分號者拋must not contain a semicolon; 其他字元於真Jet可建檔與重新開啟
//會取預設(相對路徑)之案皆於子行程內執行, 其工作目錄為自建之空夾
describe('unit-storeopt', function() {
    let root = rootOf('storeopt')
    let src = pathToFileURL(path.join(getSrcDir(), 'WOrmMdb.mjs')).href
    let loc = { url: 'mdb://:', db: 'd', cl: 'c', storage: './s.mdb', fdModels: './fd' }
    let keys = ['url', 'db', 'cl', 'storage', 'fdModels']
    let msgDot = 'must not end with a dot'
    let msgSpace = 'must not end with a space'
    let msgStr = 'must be a non-empty string'
    let spaces = ['k ', ' ', 'k  ', 'a/k ', 'a\\k ', './k ', 'a /k ', 'k. ', 'k /', 'k /.', 'k /x/..', 'c:k ', 'file:k ', 'file:a/k ']
    let noSpaces = ['a /k', ' /k', ' k', 'k .mdb', 'k\t', 'k\u3000', 'k /..', 'file:k.mdb']
    let dots = ['file:k.', 'file:a./k.mdb', 'k./x ']
    let names = [...spaces, ...noSpaces, ...dots]
    let dirDef = path.join(root, 'def')
    let WOrmMdb = null
    let bad = null

    before(async function() {
        fs.rmSync(root, { recursive: true, force: true })
        for (let d of ['bad', 'def', 'fd']) {
            fs.mkdirSync(path.join(root, d), { recursive: true })
        }
        WOrmMdb = (await importSrc('WOrmMdb.mjs')).default
        bad = runCode(src, root, `
            let fs = (await import('fs')).default
            let path = (await import('path')).default
            let { watch, tryAll } = await import(${JSON.stringify(new URL('./tools/storeOptWatch.mjs', import.meta.url).href)})
            let { badVals, locNames } = await import(process.argv[2])
            let root = ${JSON.stringify(root)}
            let loc = ${JSON.stringify(loc)}
            let ww = watch(WOrm, root)
            let one = async (...args) => {
                try {
                    await ww.W(...args).close()
                }
                catch (err) {
                    return err.message
                }
                return ww.uses.at(-1)
            }
            r = await tryAll(ww, path.join(root, 'bad'), loc)
            process.chdir(path.join(root, 'def'))
            r.def = [await one(), await one(undefined), await one(null), await one({}), await one({ url: null, db: null, cl: null, storage: null, fdModels: null })]
            r.each = {}
            for (let k of ['url', 'db', 'cl', 'storage', 'fdModels']) {
                r.each[k] = [await one({ ...loc, [k]: undefined }), await one({ ...loc, [k]: null })]
            }
            r.names = []
            for (let storage of ${JSON.stringify(names)}) {
                r.names.push(await one({ ...loc, storage }))
            }
            r.others = await one({ ...loc, modelType: 5, logging: 'yes', pk: 0, autoGenPk: 'x', useStable: 1, useEncryption: 'y', queryTimeoutMs: 'z', logDetail: 1, funLog: 'f' })
            r.left = fs.readdirSync('.')

            //genModelsByTabs之fd, 逐值於各自之空夾內執行; 回傳[所拋之訊息或null, 建出之項目]
            let wo = WOrm({ ...loc, funLog: () => {} })
            let nDir = 0
            let gen = (...args) => {
                let top = path.join(root, 'fd', String(nDir++))
                let d = path.join(top, 'in')
                fs.mkdirSync(d, { recursive: true })
                process.chdir(d)
                let msg = null
                try {
                    wo.genModelsByTabs(...args)
                }
                catch (err) {
                    msg = err.constructor === Error ? err.message : 'not an Error: ' + err
                }
                return [msg, fs.readdirSync(top, { recursive: true }).filter((v) => v !== 'in').sort()]
            }
            let tabs = { t: { id: { type: 'STRING', pk: true } } }
            r.fdBad = Object.fromEntries(badVals.map(([nm, mk]) => [nm, gen(mk(), tabs)]))
            r.fdNames = locNames.map(([v]) => gen(v, tabs))
            r.fdDef = [gen(undefined, tabs), gen(null, tabs)]
            r.fdLone = gen('a\\uD800', tabs)
            let { proxy, revoke } = Proxy.revocable({}, {})
            revoke()
            r.fdRevoked = gen(proxy, tabs)
            r.fdFirst = gen('', { 'a/b': {} })
            r.fdJson = gen('fd', tabs, { type: 'json' })
            process.chdir(root)`)
    })

    after(function() {
        fs.rmSync(root, { recursive: true, force: true })
    })

    //abs, 以root/def為工作目錄時所採用之[資料庫檔案, model檔]
    let abs = (storage, model) => [path.resolve(dirDef, storage), path.resolve(dirDef, model)]

    describe('規則2、4 無效之五鍵: 拋錯, 沒有建出任何項目, 沒有採用任何位置', function() {
        for (let key of keys) {
            for (let [nm] of badVals) {
                it(`opt.${key} is ${nm}`, function() {
                    assert.deepEqual(bad[`opt.${key} is ${nm}`], [`invalid opt.${key}: ${msgStr}`, [], []])
                })
            }
            it(`opt.${key} has a lone surrogate`, function() {
                let nm = ['url', 'db', 'cl'].includes(key) ? `opt.${key} has a lone surrogate` : `opt.${key} is a lone surrogate`
                assert.deepEqual(bad[nm], [`invalid opt.${key}: string contains lone surrogate`, [], []])
            })
        }
    })

    describe('規則6、7 組成路徑之名稱', function() {
        for (let key of ['storage', 'fdModels']) {
            for (let [v, isBad] of locNames) {
                let nm = `opt.${key} is ${JSON.stringify(v)}`
                let why = isBad ? msgDot : key === 'storage' && v.endsWith(' ') ? msgSpace : null
                it(`${nm}: ${why ?? 'accepted, used as given'}`, function() {
                    let [r, files, use] = bad[nm]
                    assert.deepEqual(files, [])
                    if (why !== null) {
                        assert.deepEqual([r, use], [`invalid opt.${key}: ${why}`, []])
                        return
                    }
                    assert.equal(r, 'constructed')

                    //各案之工作目錄為其自己之夾(不得得知其編號), 由另一鍵所採用之位置反推
                    let dir = path.dirname(key === 'storage' ? path.dirname(use[1]) : use[0])
                    assert.deepEqual(use, key === 'storage' ? [path.resolve(dir, v), path.resolve(dir, 'fd/c.js')] : [path.resolve(dir, 's.mdb'), path.resolve(dir, v, 'c.js')])
                })
            }
        }
        for (let [i, v] of names.entries()) {
            let why = spaces.includes(v) ? msgSpace : dots.includes(v) ? msgDot : null
            it(`opt.storage is ${JSON.stringify(v)}: ${why ?? 'accepted, used as given'}`, function() {
                assert.deepEqual(bad.names[i], why === null ? abs(v, 'fd/c.js') : `invalid opt.storage: ${why}`)
            })
        }
        it('opt.url、opt.db、opt.cl不套以點結尾與以空白結尾之規則', function() {
            for (let v of ['k.', 'a./b', '...', 'k ']) {
                assert.throws(() => WOrmMdb({ ...loc, url: v }), { message: 'dialect[***] is not mdb, opt.url[***]' })
                assert.equal(typeof WOrmMdb({ ...loc, db: v, cl: v }).select, 'function')
            }
        })
    })

    describe('規則3 opt本身', function() {
        for (let [nm] of badOpts) {
            it(`opt is ${nm}: throws`, function() {
                assert.deepEqual(bad[`opt is ${nm}`], ['invalid opt: must be an object', [], []])
            })
        }
        for (let [nm, t] of [['object', {}], ['function', () => {}]]) {
            it(`opt is a revoked Proxy of a ${nm}: still reported as unreadable`, function() {
                let { proxy, revoke } = Proxy.revocable(t, {})
                revoke()
                assert.throws(() => WOrmMdb(proxy), { message: 'invalid opt: must be a readable value' })
            })
        }

        //照收之物件, 其各鍵皆須採用: 種類檢查用到storage, init用到fdModels與cl, 解析用到url
        class Cfg {
            constructor(o) {
                this.o = o
            }
        }
        for (let k of keys) {
            Object.defineProperty(Cfg.prototype, k, {
                get() {
                    return this.o[k]
                }
            })
        }
        class Tagged extends Cfg {
            get [Symbol.toStringTag]() {
                return 'Tagged'
            }
        }
        for (let [nm, mk] of [
            ['plain object', (o) => o],
            ['object without prototype', (o) => Object.assign(Object.create(null), o)],
            ['object inheriting the keys', (o) => Object.create(o)],
            ['class instance with getters', (o) => new Cfg(o)],
            ['class instance with its own tag', (o) => new Tagged(o)],
            ['Proxy of a plain object', (o) => new Proxy(o, {})],
            ['frozen object', (o) => Object.freeze(o)],
            ['module namespace', (o) => import(`data:text/javascript,${encodeURIComponent(keys.map((k) => `export let ${k} = ${JSON.stringify(o[k])}`).join('\n'))}`)],
        ]) {
            it(`opt is a ${nm}: its url, db, cl, storage and fdModels are used`, async function() {
                let fd = path.join(root, `model ${nm}`)
                fs.mkdirSync(fd)
                fs.writeFileSync(path.join(fd, 'c1.js'), 'throw new Error(\'c1 is loaded\')', 'utf8')

                //storage所指者為資料夾, 故createStorage以固定詞彙拒絕而不啟動執行檔
                let w = WOrmMdb(await mk({ url: 'mdb://:', db: 'd', cl: 'c1', storage: fd, fdModels: fd }))
                await assert.rejects(w.createStorage(), { message: 'invalid opt.storage: must be a file or not exist' })
                let si = await w.init()
                await si.close()
                assert.equal(si.err, 'can not import model: c1, failed to load c1.js: c1 is loaded')
                let o = await mk({ url: 'x://a', db: 'd', cl: 'c1', storage: fd, fdModels: fd })
                assert.throws(() => WOrmMdb(o), { message: 'dialect[***] is not mdb, opt.url[***]' })
            })
        }
    })

    describe('規則1 未給者取預設', function() {
        for (let [i, nm] of ['not given', 'undefined', 'null', 'an empty object', 'an object whose keys are all null'].entries()) {
            it(`opt is ${nm}`, function() {
                assert.deepEqual(bad.def[i], abs('worm.mdb', 'models/test.js'))
            })
        }
        let defs = { url: abs('s.mdb', 'fd/c.js'), db: abs('s.mdb', 'fd/c.js'), cl: abs('s.mdb', 'fd/test.js'), storage: abs('worm.mdb', 'fd/c.js'), fdModels: abs('s.mdb', 'models/c.js') }
        for (let key of keys) {
            it(`opt.${key} is undefined, null: the default is used, the others are used as given`, function() {
                assert.deepEqual(bad.each[key], [defs[key], defs[key]])
            })
        }
        it('以上各案皆未建出任何項目', function() {
            assert.deepEqual(bad.left, [])
        })
    })

    describe('規則5 次序與讀取次數', function() {
        let revoked = () => {
            let { proxy, revoke } = Proxy.revocable({}, {})
            revoke()
            return proxy
        }
        let first = (o) => {
            try {
                WOrmMdb({ ...loc, ...o })
            }
            catch (err) {
                return err.message
            }
        }
        let order = ['db', 'cl', 'url', 'storage', 'fdModels', 'pk']
        it('皆為孤立代理字元者依db、cl、url、storage、fdModels、pk之序', function() {
            for (let i = 0; i < order.length; i++) {
                let o = Object.fromEntries(order.slice(i).map((k) => [k, 'a\uD800']))
                assert.equal(first(o), `invalid opt.${order[i]}: string contains lone surrogate`)
            }
        })
        it('不可讀者先報, 不論其他鍵是否無效', function() {
            for (let k of ['url', 'cl', 'storage', 'fdModels', 'pk', 'modelType', 'autoGenPk', 'useStable', 'queryTimeoutMs']) {
                assert.equal(first({ db: 5, [k]: revoked() }), `invalid opt.${k}: must be a readable value`)
            }
            let ks = ['url', 'db', 'cl', 'fdModels', 'modelType', 'pk', 'autoGenPk', 'useStable', 'queryTimeoutMs', 'storage']
            for (let i = 0; i < ks.length; i++) {
                let o = Object.fromEntries(ks.slice(i).map((k) => [k, revoked()]))
                assert.equal(first(o), `invalid opt.${ks[i]}: must be a readable value`)
            }
        })
        it('含NUL者不於建構時拒絕', function() {
            for (let k of [...keys, 'pk']) {
                assert.equal(first({ [k]: k === 'url' ? 'mdb://a\u0000:b' : 'a\u0000b' }), undefined, k)
            }
        })
        it('五鍵與pk先於opt.url之解析', function() {
            assert.equal(first({ url: 'x://a', fdModels: 5 }), `invalid opt.fdModels: ${msgStr}`)
            assert.equal(first({ url: 'x://a', pk: 'a\uD800' }), 'invalid opt.pk: string contains lone surrogate')
            assert.equal(first({ url: 'x://a' }), 'dialect[***] is not mdb, opt.url[***]')
            assert.equal(first({ url: '://a' }), 'no dialect in opt.url, opt.url[***]')
        })
        it('以點結尾之資料夾與以空白結尾之檔名同時有者報前者', function() {
            assert.equal(first({ storage: 'a./k ' }), `invalid opt.storage: ${msgDot}`)
        })
        it('每鍵只讀一次', function() {
            let log = []
            let o = {}
            for (let k of keys) {
                Object.defineProperty(o, k, {
                    get: () => {
                        log.push(k)
                        return loc[k]
                    }
                })
            }
            WOrmMdb(o)
            assert.deepEqual(log.sort(), [...keys].sort())
        })
        it('不改寫呼叫端之opt', function() {
            let o = { cl: null, storage: './s.mdb' }
            WOrmMdb(o)
            assert.deepEqual(o, { cl: null, storage: './s.mdb' })
        })
    })

    it('規則10 其餘鍵給了而型別不符者仍忽略並用預設', function() {
        assert.deepEqual(bad.others, abs('s.mdb', 'fd/c.js'))
    })

    describe('規則9 genModelsByTabs之fd', function() {
        for (let [nm] of badVals) {
            it(`fd is ${nm}: throws, nothing written`, function() {
                assert.deepEqual(bad.fdBad[nm], [`invalid fd: ${msgStr}`, []])
            })
        }
        for (let [i, [v, isBad]] of locNames.entries()) {
            //名稱以空白結尾之資料夾不由本規則拒絕, 但Windows建不出, 由w-orm-reladb之genModelsByTabs回報(原行為)
            let isNoDir = !isBad && process.platform === 'win32' && v.split('/').some((s) => s.endsWith(' '))
            it(`fd is ${JSON.stringify(v)}: ${isBad ? 'throws, nothing written' : isNoDir ? 'not refused by the check, the folder can not be created' : 'accepted, written there'}`, function() {
                let [msg, files] = bad.fdNames[i]
                if (isBad || isNoDir) {
                    assert.deepEqual([msg, files], [`invalid fd: ${isBad ? msgDot : 'can not create the folder'}`, []])
                    return
                }
                assert.equal(msg, null)
                assert.equal(files.includes(path.join('in', v, 't.js')), true, JSON.stringify(files))
            })
        }
        it('fd is undefined, null: written to ./models', function() {
            let ans = [null, [path.join('in', 'models'), path.join('in', 'models', 't.js')]]
            assert.deepEqual(bad.fdDef, [ans, ans])
        })
        it('fd has a lone surrogate, fd is unreadable: throws, nothing written', function() {
            assert.deepEqual(bad.fdLone, ['invalid fd: string contains lone surrogate', []])
            assert.deepEqual(bad.fdRevoked, ['invalid fd: must be a readable value', []])
        })
        it('fd與tabs皆無效者報fd', function() {
            assert.deepEqual(bad.fdFirst, [`invalid fd: ${msgStr}`, []])
        })
        it('有效之fd: 其後之tabs與opt照所給者採用(type為json者只寫出json檔)', function() {
            assert.deepEqual(bad.fdJson, [null, [path.join('in', 'fd'), path.join('in', 'fd', 't.json')]])
        })
    })

    it('規則12 storage含分號者建構時拋出, 不建出任何項目; 工作目錄含分號而storage為相對路徑者亦同; fdModels不套', function() {
        let msg = 'invalid opt.storage: must not contain a semicolon'
        for (let storage of ['./a;b.mdb', './a;b/k.mdb', ';', 'a.mdb;Mode=Read', path.join(root, 'a;b.mdb')]) {
            assert.throws(() => WOrmMdb({ ...loc, storage }), { message: msg }, storage)
        }
        assert.doesNotThrow(() => WOrmMdb({ ...loc, storage: './a；b.mdb', fdModels: './a;b' }))
        let d = path.join(root, 'semi;colon')
        fs.mkdirSync(d)
        let r = runCode(src, d, `
            r = []
            for (let storage of ['./s.mdb', undefined, ${JSON.stringify(path.join(root, 'ok.mdb'))}]) {
                try {
                    WOrm({ url: 'mdb://:', storage })
                    r.push(null)
                }
                catch (err) {
                    r.push(err.message)
                }
            }
            r.push((await import('fs')).readdirSync('.'))`)
        assert.deepEqual(r, [msg, msg, null, []])
    })

    it('規則12 真Jet: 路徑含其他字元者可建檔, 重新開啟後可寫入與讀回, 檔案位於所指之處(只限Windows)', async function() {
        if (process.platform !== 'win32') {
            this.skip()
        }
        this.timeout(120000)
        let jetOpen = (await importSrc('jet.mjs')).default
        for (let [i, seg] of ['a\'b', '\'ab\'', 'a=b', '{ab', 'ab}', '{ab}', ' ab', 'a b', 'a,b', 'a#b', '資料', 'a；b'].entries()) {
            for (let fp of [path.join(root, `chr${i}`, seg, 'k.mdb'), path.join(root, `chr${i}`, `${seg}.mdb`)]) {
                fs.mkdirSync(path.dirname(fp), { recursive: true })
                let w = WOrmMdb({ url: 'mdb://:', cl: 'users', fdModels: './models', storage: fp })
                assert.equal(await w.createStorage(), 'created', seg)
                assert.equal(fs.existsSync(fp), true, seg)
                await jetOpen({ path: fp }).execute('CREATE TABLE [users] ([id] TEXT(255) CONSTRAINT [pk] PRIMARY KEY, [name] TEXT(255), [value] DOUBLE)')
                await w.insert({ id: 'k' })
                assert.equal((await w.select()).length, 1, seg)
            }
        }
    })

    //甲夾為建構與呼叫時之工作目錄, 乙夾有同名之資料庫檔與model檔; 每次呼叫後立即切換到乙夾
    for (let [t, isAbs] of [['相對路徑', false], ['絕對路徑', true]]) {
        it(`規則11 真Jet: 給${t}, 每次呼叫後立即切換到有同名項目之資料夾, 各函數皆只讀寫原處(只限Windows)`, async function() {
            if (process.platform !== 'win32') {
                this.skip()
            }
            this.timeout(120000)
            let [a, b] = ['a', 'b'].map((v) => path.join(root, `cwd-${isAbs}`, v))
            for (let d of [a, b]) {
                fs.mkdirSync(path.join(d, 'md'), { recursive: true })
            }
            fs.copyFileSync('./models/users.js', path.join(a, 'md', 'users.js'))
            fs.writeFileSync(path.join(b, 'md', 'users.js'), 'throw new Error(\'the model in the other folder is loaded\')', 'utf8')

            //乙夾之同名資料庫有同名之表與一列, 若誤用乙夾, 讀寫皆會成功而結果不同
            let jetOpen = (await importSrc('jet.mjs')).default
            let fpB = path.join(b, 'k.mdb')
            assert.equal(await WOrmMdb({ url: 'mdb://:', cl: 'users', storage: fpB }).createStorage(), 'created')
            let sqlTab = 'CREATE TABLE [users] ([id] TEXT(255) CONSTRAINT [pk] PRIMARY KEY, [name] TEXT(255), [value] DOUBLE)'
            await jetOpen({ path: fpB }).execute(sqlTab)
            await jetOpen({ path: fpB }).execute('INSERT INTO [users] ([id], [name]) VALUES (\'other\', \'b\')')
            let bytesB = fs.readFileSync(fpB)

            let at = (v) => isAbs ? path.join(a, v) : `./${v}`
            let r = runCode(src, a, `
                let [a, b] = ${JSON.stringify([a, b])}
                let w = WOrm({ url: 'mdb://:', cl: 'users', fdModels: ${JSON.stringify(at('md'))}, storage: ${JSON.stringify(at('k.mdb'))}, funLog: () => {} })
                let go = async (fun) => {
                    process.chdir(a)
                    let pm = fun()
                    process.chdir(b)
                    return await pm
                }
                r = {}
                r.create = await go(() => w.createStorage())
                r.again = await go(() => w.createStorage())
                await (await import(new URL('./jet.mjs', process.argv[1]).href)).default({ path: a + '/k.mdb' }).execute(${JSON.stringify(sqlTab)})
                r.insert = await go(() => w.insert([{ id: 'k1', name: 'x' }, { id: 'k2', name: 'y' }, { id: 'k3', name: 'z' }]))
                r.insertBulk = await go(() => w.insertBulk([{ id: 'k4', name: 'w' }]))
                r.save = await go(() => w.save([{ id: 'k1', name: 'x2' }]))
                r.del = await go(() => w.del([{ id: 'k2' }]))
                r.delAll = await go(() => w.delAll({ name: 'z' }))
                r.select = (await go(() => w.select())).map((v) => [v.id, v.name]).sort()
                r.selectByPk = (await go(() => w.selectByPk('k1'))).name
                r.init = await go(async () => {
                    let i = await w.init()
                    await i.close()
                    return i.err
                })
                await go(async () => w.genModelsByTabs(${JSON.stringify(at('gen'))}, { t: { id: { type: 'STRING', pk: true } } }))`)
            assert.deepEqual(r, {
                create: 'created',
                again: 'existed',
                insert: { n: 3, nInserted: 3, ok: 1 },
                insertBulk: { n: 1, nInserted: 1, ok: 1 },
                save: [{ n: 1, nInserted: 0, nModified: 1, ok: 1 }],
                del: [{ n: 1, nDeleted: 1, ok: 1 }],
                delAll: { n: 1, nDeleted: 1, ok: 1 },
                select: [['k1', 'x2'], ['k4', 'w']],
                selectByPk: 'x2',
                init: null,
            })
            let list = (d) => fs.readdirSync(d, { recursive: true }).sort()
            assert.deepEqual(list(a), ['gen', path.join('gen', 't.js'), 'k.mdb', 'md', path.join('md', 'users.js')])
            assert.deepEqual(list(b), ['k.mdb', 'md', path.join('md', 'users.js')])
            assert.equal(fs.readFileSync(fpB).equals(bytesB), true)
        })
    }

    it('規則11 建構後改變工作目錄: model取自原資料夾', function() {
        let d = path.join(root, 'cwd')
        fs.mkdirSync(path.join(d, 'other'), { recursive: true })
        fs.mkdirSync(path.join(d, 'md'))
        fs.copyFileSync('./models/users.js', path.join(d, 'md', 'users.js'))
        let r = runCode(src, d, `
            let w = WOrm({ url: 'mdb://:', cl: 'users', fdModels: './md', storage: './k.mdb' })
            process.chdir('./other')
            let i = await w.init()
            r = [i.err, Object.keys(i.mds)]
            await i.close()`)
        assert.deepEqual(r, [null, ['users']])
    })

    it('真Jet: 只有空白之環境變數等無效值不再於工作目錄建出預設之worm.mdb, 有效者建於所指之處(只限Windows)', function() {
        if (process.platform !== 'win32') {
            this.skip()
        }
        let d = path.join(root, 'jet')
        fs.mkdirSync(d)
        let r = runCode(src, d, `
            r = []
            for (let storage of ['', 5, './a.mdb', null]) {
                try {
                    r.push(await WOrm({ url: 'mdb://:', storage }).createStorage())
                }
                catch (err) {
                    r.push(err.message)
                }
                r.push((await import('fs')).readdirSync('.').sort())
            }`)
        let msg = `invalid opt.storage: ${msgStr}`
        assert.deepEqual(r, [msg, [], msg, [], 'created', ['a.mdb'], 'created', ['a.mdb', 'worm.mdb']])
    })

})
