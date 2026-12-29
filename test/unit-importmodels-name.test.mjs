import fs from 'fs'
import assert from 'assert'
import { isWindows, setupStorage, cleanStorage, mkOpt } from './unit-setup.mjs'
import { importSrc } from './tools/srcDir.mjs'


//spec: sgud/rule/rulebook_data.md 之 R-MODELNAME-01(第1204項之w-orm-mdb一輪): 資料表名稱(opt.cl)須為有效檔名(w-orm-reladb之isModelFileName), 否則不組路徑、不讀不寫任何檔
//  S7(R-PKNAME-01) model有欄名與opt.pk只差大小寫者, 於初始化時以固定文字拒絕(Jet之欄名不分大小寫, 該欄即主鍵欄), 不讀寫資料庫; 欄名與opt.pk完全相符者照常
//規格句:
//  S1 名稱含路徑分隔字元、為.或..、為空、含NUL或孤立代理字元、非字串者, initSequelize(匯入model之唯一入口)以can not import model拒絕;
//     夾外之js檔不被載入執行(全域旗標不被設定)、夾外之檔不被改寫(1.0.116以前對未標主鍵之model檔補primaryKey而寫檔)
//  S2 有效檔名(英數、空白、中文、含點)照常匯入; model未標主鍵者於記憶體內以opt.pk欄為主鍵, model檔之內容與修改時間不變
//  S3 名稱為__proto__(有效檔名): 回傳物件以自有鍵存放, 不改寫原型
//  S4 經WOrmMdb(opt.cl)走同一檢核: 整批reject為can not import model, 夾外之檔不被執行、不被改寫
//  S5 model檔所定義之名稱與opt.cl不同、而opt.cl恰為Object.prototype上之鍵(constructor)者, 以can not find model拒絕, 不得取到原型上之值
//  S6 失敗訊息分辨兩種情形(R-MODELNAME-03): model檔不存在者為need to use genModelsByDB…or create <檔名>;
//     檔存在而載入失敗(語法錯誤、定義函數拋錯、非合法JSON、同名者為資料夾)者為failed to load <檔名>: <原因>, 原因遮罩憑證, 各函數之reject與error事件相同
//  S8 同一行程內改寫model檔者, 其後之操作用新定義(同一實例與新建之實例相同), 不沿用先前載入者; js與json行為相同

let BASE = 'test/_tmp/unit-importmodels-name'
let FD = `${BASE}/models`

//id欄刻意不標主鍵: 1.0.116以前於載入前會改寫此檔(補primaryKey), 故可一併驗[夾內夾外之檔皆不被改寫]
let modelJs = (name, flag) => `module.exports = function(sequelize, DataTypes) {
    ${flag ? `globalThis.${flag} = 1` : ''}
    return sequelize.define('${name}', {
        'id': {
            type: DataTypes.STRING,
        },
    }, { tableName: '${name}' })
}
`
let modelJson = (name) => `{ table: '${name}', fields: { id: { type: 'STRING' } }, options: { tableName: '${name}' } }`

let outs = ['evil_mdb.js', 'evil_mdb.json']
let writeOuts = () => {
    fs.writeFileSync(`${BASE}/evil_mdb.js`, modelJs('evil_mdb', '__MDBNAME'), 'utf8')
    fs.writeFileSync(`${BASE}/evil_mdb.json`, modelJson('evil_mdb'), 'utf8')
}
let readOuts = () => outs.map((v) => fs.readFileSync(`${BASE}/${v}`, 'utf8'))

let bad = [
    ['上層穿越(/)', '../evil_mdb'],
    ['上層穿越(反斜線)', '..\\evil_mdb'],
    ['含/', 'a/b'],
    ['含反斜線', 'a\\b'],
    ['空字串', ''],
    ['單點', '.'],
    ['雙點', '..'],
    ['含NUL', 'a\0b'],
    ['孤立高代理', `a${String.fromCharCode(0xd800)}b`],
    ['孤立低代理', `a${String.fromCharCode(0xdc00)}b`],
    ['絕對路徑', '/abs'],
    ['數字', 12],
    ['null', null],
    ['undefined', undefined],
    ['陣列', ['../evil_mdb']],
]


describe('unit-importmodels-name', function() {

    let initSequelize = null
    let load = (cl, modelType) => initSequelize({ cl, modelType, fdModels: FD, pk: 'id', logging: false })

    before(async function() {
        initSequelize = (await importSrc('queryMemory.mjs')).initSequelize
        fs.rmSync(BASE, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
        fs.mkdirSync(FD, { recursive: true })
        for (let n of ['ok x', '使用者', 'a.b', 'plain_1', '__proto__']) {
            fs.writeFileSync(`${FD}/${n}.js`, modelJs(n, ''), 'utf8')
            fs.writeFileSync(`${FD}/${n}.json`, modelJson(n), 'utf8')
        }
    })

    beforeEach(function() {
        writeOuts()
    })

    afterEach(function() {
        delete globalThis.__MDBNAME
    })

    after(function() {
        fs.rmSync(BASE, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    })


    describe('S1 無效檔名: 拒絕匯入, 夾外之檔不載入、不改寫', function() {
        for (let type of ['js', 'json']) {
            for (let [label, nm] of bad) {
                it(`${type} ${label}`, async function() {
                    let before = readOuts()
                    let e = null
                    try {
                        let r = await load(nm, type)
                        await r.sequelize.close()
                    }
                    catch (err) {
                        e = err
                    }
                    assert.strictEqual(typeof globalThis.__MDBNAME, 'undefined', '夾外之js檔被載入執行')
                    assert.deepStrictEqual(readOuts(), before, '夾外之檔被改寫')
                    assert.ok(typeof e === 'string' && e.indexOf('can not import model: ') === 0, '應拒絕匯入')
                })
            }
        }
    })


    describe('S2 有效檔名照常匯入', function() {
        for (let type of ['js', 'json']) {
            for (let nm of ['ok x', '使用者', 'a.b', 'plain_1']) {
                it(`${type} ${nm}`, async function() {
                    let fp = `${FD}/${nm}.${type}`
                    let c0 = fs.readFileSync(fp, 'utf8')
                    let t0 = fs.statSync(fp).mtimeMs
                    let r = await load(nm, type)
                    try {
                        assert.deepStrictEqual(Object.keys(r.mds), [nm])
                        assert.strictEqual(r.mds[nm].tableName, nm)
                        assert.deepStrictEqual(r.mds[nm].primaryKeyAttributes, ['id'], '未標主鍵之id欄於記憶體內為主鍵')
                        assert.strictEqual(fs.readFileSync(fp, 'utf8'), c0, 'model檔被改寫')
                        assert.strictEqual(fs.statSync(fp).mtimeMs, t0)
                    }
                    finally {
                        await r.sequelize.close()
                    }
                })
            }
        }
    })


    describe('S3 名稱為__proto__(有效檔名): 回傳物件以自有鍵存放, 不改寫原型', function() {
        for (let type of ['js', 'json']) {
            it(`${type}`, async function() {
                let r = await load('__proto__', type)
                try {
                    assert.strictEqual(Object.getPrototypeOf(r.mds), Object.prototype, '原型被改寫')
                    assert.deepStrictEqual(Object.keys(r.mds), ['__proto__'])
                    assert.strictEqual(Object.getOwnPropertyDescriptor(r.mds, '__proto__').value.tableName, '__proto__')
                }
                finally {
                    await r.sequelize.close()
                }
            })
        }
    })


    ;(isWindows() ? describe : describe.skip)('S4、S5 經WOrmMdb(opt.cl)', function() {

        let fdTmp = null
        let fpStorage = null
        let WOrmMdb = null
        let fdsRe = []

        before(async function() {
            let r = setupStorage('importmodels-name')
            fdTmp = r.fdTmp
            fpStorage = r.fpStorage
            WOrmMdb = (await importSrc('WOrmMdb.mjs')).default
        })

        after(function() {
            cleanStorage(fdTmp)
            fdsRe.forEach(cleanStorage)
        })

        let run = async(f) => {
            try {
                await f()
            }
            catch (err) {
                return String((err && err.message) || err)
            }
            return null
        }

        for (let type of ['js', 'json']) {
            for (let fn of ['select', 'selectByPk', 'insert', 'insertBulk', 'save', 'del', 'delAll']) {
                it(`S4 ${type} ${fn}: cl為上層穿越`, async function() {
                    let before = readOuts()
                    let w = WOrmMdb(mkOpt(fpStorage, { cl: '../evil_mdb', fdModels: FD, modelType: type }))
                    let arg = fn === 'selectByPk' ? 'a' : (fn === 'select' ? {} : (fn === 'delAll' ? { id: 'a' } : [{ id: 'a' }]))
                    let m = await run(() => w[fn](arg))
                    assert.strictEqual(typeof globalThis.__MDBNAME, 'undefined', '夾外之js檔被載入執行')
                    assert.deepStrictEqual(readOuts(), before, '夾外之檔被改寫')
                    assert.ok(m !== null && m.indexOf('can not import model: ../evil_mdb') === 0, `應以匯入失敗整批reject, 實得: ${m}`)
                })
            }
        }

        it('S5 model檔所定義之名稱與cl(constructor)不同: can not find model, 不取到Object.prototype.constructor', async function() {
            fs.writeFileSync(`${FD}/constructor.js`, modelJs('other_name', ''), 'utf8')
            let w = WOrmMdb(mkOpt(fpStorage, { cl: 'constructor', fdModels: FD, modelType: 'js' }))
            let m = await run(() => w.insert([{ id: 'a' }]))
            assert.strictEqual(m, 'can not find model [constructor]')
        })

        it('S5 model檔所定義之名稱與cl相同(constructor)者照常取得model(其後之失敗只能來自資料表不存在)', async function() {
            fs.writeFileSync(`${FD}/toString.js`, modelJs('toString', ''), 'utf8')
            let w = WOrmMdb(mkOpt(fpStorage, { cl: 'toString', fdModels: FD, modelType: 'js' }))
            let m = await run(() => w.select({}))
            assert.ok(m !== null && m.indexOf('can not find model') < 0 && m.indexOf('can not import model') < 0, `實得: ${m}`)
        })

        //all, 全部公開函數各執行一次, 回傳{ms(各函數之reject訊息),evs(error事件之[函數名,訊息])}
        let fnArgs = { select: {}, selectByPk: 'a', insert: { id: 'a' }, insertBulk: [{ id: 'a' }], save: { id: 'a' }, del: { id: 'a' }, delAll: {} }
        let all = async (w) => {
            let evs = []
            w.on('error', (mode, data, msg) => {
                evs.push([mode, msg])
            })
            let ms = []
            for (let [fn, arg] of Object.entries(fnArgs)) {
                ms.push([fn, await run(() => w[fn](arg))])
            }
            return { ms, evs }
        }

        for (let type of ['js', 'json']) {
            it(`S6 ${type}: model檔不存在`, async function() {
                let w = WOrmMdb(mkOpt(fpStorage, { cl: 'no_such', fdModels: FD, modelType: type }))
                let msg = `can not import model: no_such, need to use genModelsByDB, genModelsByTabs or create no_such.${type}`
                let r = await all(w)
                assert.deepStrictEqual(r.ms, Object.keys(fnArgs).map((fn) => [fn, msg]))
                assert.deepStrictEqual(r.evs, r.ms)
            })
        }

        let loads = [
            ['語法錯誤', 'js', 'bad_syntax', 'module.exports = function(sequelize, DataTypes) {\n    return {{\n}\n', /./],
            ['定義函數拋錯', 'js', 'bad_throw', 'module.exports = function() {\n    throw new Error(\'define secretpw end\')\n}\n', /^define \*\*\* end$/],
            ['拋出無訊息之值', 'js', 'bad_empty', 'module.exports = function() {\n    throw null\n}\n', /^unknown error$/],
            ['非合法JSON', 'json', 'bad_json', '{ table: \'bad_json\', fields: {', /./],
        ]
        for (let [nm, type, cl, content, re] of loads) {
            it(`S6 ${type}: model檔存在而載入失敗(${nm})`, async function() {
                fs.writeFileSync(`${FD}/${cl}.${type}`, content, 'utf8')
                let w = WOrmMdb(mkOpt(fpStorage, { url: 'mdb://username:secretpw', cl, fdModels: FD, modelType: type }))
                let { ms, evs } = await all(w)
                let msg = ms[0][1]
                let head = `can not import model: ${cl}, failed to load ${cl}.${type}: `
                assert.ok(msg.startsWith(head), msg)
                assert.match(msg.slice(head.length), re)
                assert.deepStrictEqual(ms, Object.keys(fnArgs).map((fn) => [fn, msg]))
                assert.deepStrictEqual(evs, ms)
                assert.strictEqual((await w.init()).err, msg)
            })
        }

        it('S6 js: 同名者為資料夾', async function() {
            fs.mkdirSync(`${FD}/as_dir.js`)
            let w = WOrmMdb(mkOpt(fpStorage, { cl: 'as_dir', fdModels: FD, modelType: 'js' }))
            let { ms, evs } = await all(w)
            assert.ok(ms[0][1].startsWith('can not import model: as_dir, failed to load as_dir.js: '), ms[0][1])
            assert.deepStrictEqual(ms, Object.keys(fnArgs).map((fn) => [fn, ms[0][1]]))
            assert.deepStrictEqual(evs, ms)
        })

        for (let type of ['js', 'json']) {
            for (let isNew of [false, true]) {
                it(`S8 ${type}: 改寫model檔後, ${isNew ? '新建之實例' : '同一實例'}用新定義寫入與讀出`, async function() {
                    let { fdTmp: fdRe, fpStorage: fp } = setupStorage(`importmodels-re-${type}-${isNew}`)
                    fdsRe.push(fdRe)
                    let fd = `${fdRe}/models`
                    fs.mkdirSync(fd)
                    let put = (ks) => {
                        let fields = ks.map((k) => {
                            let t = k === 'value' ? 'DOUBLE' : 'STRING'
                            return `${k}: { type: ${type === 'js' ? `DataTypes.${t}` : `'DataTypes.${t}'`}, primaryKey: ${k === 'id'} }`
                        }).join(', ')
                        let s = `'users', { ${fields} }, { tableName: 'users' }`
                        fs.writeFileSync(`${fd}/users.${type}`, type === 'js' ? `module.exports = (sequelize, DataTypes) => sequelize.define(${s})\n` : `{ table: 'users', fields: { ${fields} }, options: { tableName: 'users' } }`, 'utf8')
                    }
                    let make = () => WOrmMdb(mkOpt(fp, { fdModels: fd, modelType: type }))

                    //先以只有id與name之定義執行, value不寫入(讀出之欄位依資料表, 不依定義); 其後補上value欄之定義再執行
                    put(['id', 'name'])
                    let w = make()
                    await w.insert({ id: 'a', name: 'na', value: 1.5 })
                    assert.deepStrictEqual(await w.selectByPk('a'), { id: 'a', name: 'na', value: null })
                    put(['id', 'name', 'value'])
                    w = isNew ? make() : w
                    await w.insert({ id: 'b', name: 'nb', value: 2.5 })
                    assert.deepStrictEqual(await w.selectByPk('b'), { id: 'b', name: 'nb', value: 2.5 })
                })
            }
        }

        //S7, 各model之欄位設定; pk為opt.pk
        let cols = (o) => {
            return Object.entries(o).map(([k, b]) => [k, b ? '{ type: DataTypes.STRING, primaryKey: true }' : '{ type: DataTypes.STRING }'])
        }
        let caseModels = [
            ['主鍵欄名只差大小寫', 'pkcase_a', 'id', { ID: true, name: false }],
            ['主鍵欄名只差大小寫而未標主鍵', 'pkcase_b', 'id', { Id: false, name: false }],
            ['另有非主鍵欄之欄名與主鍵只差大小寫', 'pkcase_c', 'id', { id: true, ID: false }],
            ['opt.pk非id', 'pkcase_d', 'userKey', { USERKEY: true, name: false }],
            ['非ASCII字母', 'pkcase_e', 'clé', { 'CLÉ': true }],
        ]
        for (let [nm, cl, pk, o] of caseModels) {
            for (let type of ['js', 'json']) {
                it(`S7 ${type}: ${nm}, 全部函數以固定文字拒絕並各發出一次error事件, 資料庫檔不變`, async function() {
                    let fields = cols(o).map(([k, v]) => `'${k}': ${type === 'js' ? v : v.replace('DataTypes.STRING', '\'STRING\'')}`).join(', ')
                    let content = type === 'js' ? `module.exports = (sequelize, DataTypes) => sequelize.define('${cl}', { ${fields} }, { tableName: '${cl}' })\n` : `{ table: '${cl}', fields: { ${fields} }, options: { tableName: '${cl}' } }`
                    fs.writeFileSync(`${FD}/${cl}.${type}`, content, 'utf8')
                    let buf = fs.readFileSync(fpStorage)
                    let w = WOrmMdb(mkOpt(fpStorage, { cl, pk, fdModels: FD, modelType: type }))
                    let msg = `invalid model [${cl}]: a column name differs from pk column [${pk}] only in letter case`
                    let { ms, evs } = await all(w)
                    assert.deepStrictEqual(ms, Object.keys(fnArgs).map((fn) => [fn, msg]))
                    assert.deepStrictEqual(evs, ms)
                    let si = await w.init()
                    assert.deepStrictEqual([si.err, si.mds], [msg, null])
                    await si.close()
                    assert.ok(buf.equals(fs.readFileSync(fpStorage)))
                })
            }
        }

        it('S7 對照: 欄名與opt.pk完全相符者照常匯入, 其他欄之大小寫不受限', async function() {
            fs.writeFileSync(`${FD}/pkcase_ok.js`, 'module.exports = (sequelize, DataTypes) => sequelize.define(\'pkcase_ok\', { ID: { type: DataTypes.STRING, primaryKey: true }, idx: { type: DataTypes.STRING }, Name: { type: DataTypes.STRING } }, { tableName: \'pkcase_ok\' })\n', 'utf8')
            let w = WOrmMdb(mkOpt(fpStorage, { cl: 'pkcase_ok', pk: 'ID', fdModels: FD, modelType: 'js' }))
            let si = await w.init()
            assert.strictEqual(si.err, null)
            assert.deepStrictEqual(Object.keys(si.mds), ['pkcase_ok'])
            await si.close()
        })

    })

})
