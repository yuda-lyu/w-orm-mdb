import assert from 'assert/strict'
import fs from 'fs'
import path from 'path'
import { isWindows, cleanStorage } from './unit-setup.mjs'
import { importSrc } from './tools/srcDir.mjs'
import { mkStubInst, DataTypes } from './tools/stubInst.mjs'


//spec: sgud/rule/rulebook_io.md 之 R-URLCRED-01(opt.url之帳號與密碼)
//  U1 opt.useEncryption為true時帳號與密碼各自以百分比解碼後使用; 加密檔之密碼為<帳號>:<密碼>之解碼後形式, 不同之帳密不得開啟同一檔
//  U2 無法解碼、解碼後含NUL或孤立代理、解碼後之資料庫密碼含;或首尾為空白或以引號起首或結尾或含空白類以外之控制字元者, 建構時拋出invalid username or password in opt.url, 不回顯值
//  U3 網址之://之後另有未編碼之@或://者, 於opt.useEncryption時建構即拋出同一訊息; 未加密者不使用帳密, 不解碼不檢核
//  U5 未加密者不解析帳密段: 沒有帳密、只有其一、段數不符者皆可建構; 加密者照舊必須有帳號與密碼
//  U4 網址內所寫者與解碼後者兩種形式皆於對外錯誤遮罩


describe('unit-urlcred', function() {

    this.timeout(120000)

    let WOrmMdb = null
    let jetOpen = null
    let fd = path.resolve('./test/temp-urlcred')

    before(async function() {
        WOrmMdb = (await importSrc('WOrmMdb.mjs')).default
        jetOpen = (await importSrc('jet.mjs')).default
        cleanStorage(fd)
        fs.mkdirSync(fd, { recursive: true })
    })

    after(function() {
        cleanStorage(fd)
    })

    let mk = (url, ext = {}) => {
        return WOrmMdb({ url, useEncryption: true, cl: 'users', fdModels: './test/assets/models', ...ext })
    }

    let bads = [
        ['密碼之%後非十六進位', 'mdb://username:p%zz'],
        ['密碼以%結尾', 'mdb://username:p%'],
        ['帳號無法解碼', 'mdb://u%E4%B8:password'],
        ['密碼解碼後含NUL', 'mdb://username:p%00w'],
        ['帳號解碼後含NUL', 'mdb://u%00:password'],
    ]
    for (let [nm, url] of bads) {
        it(`U2 ${nm}: 建構時拋出, 不回顯值`, function() {
            assert.throws(() => mk(url), { message: 'invalid username or password in opt.url, opt.url[mdb://***]' })
        })
    }

    //Jet之連線字串以;分隔項目、去除值之首尾空白、把起首之引號視為引用, 故檔案實際之密碼會與所給者不同, 或建檔失敗;
    //以引號結尾或含空白類以外之控制字元者, 檔案建得出而開不了
    let enc = encodeURIComponent
    let badPws = [
        ['密碼以;結尾', 'user', 'pa;'],
        ['密碼中間含;', 'user', 'pa;x'],
        ['帳號含;', 'us;er', 'pw'],
        ['密碼以空白結尾', 'user', 'pw '],
        ['帳號以空白起首', ' user', 'pw'],
        ['密碼以tab結尾', 'user', 'pw\t'],
        ['密碼以換行結尾', 'user', 'pw\n'],
        ['帳號以不換行空白起首', '\u00a0user', 'pw'],
        ['密碼以全形空白結尾', 'user', 'pw\u3000'],
        ['帳號以雙引號起首', '"user', 'pw'],
        ['帳號以單引號起首', '\'user', 'pw'],
        ['密碼以雙引號結尾', 'user', 'pw"'],
        ['密碼以單引號結尾', 'user', 'pw\''],
        ['密碼含控制字元U+0001', 'user', 'p\u0001w'],
        ['密碼含控制字元U+007F', 'user', 'p\u007fw'],
        ['帳號含控制字元U+009F', 'us\u009fer', 'pw'],
        ['密碼全為空白', 'user', ' '],
    ]
    for (let [nm, user, pw] of badPws) {
        it(`U2 ${nm}: 建構時拋出, 不回顯值; 未加密者不受影響`, function() {
            let url = `mdb://${enc(user)}:${enc(pw)}`
            assert.throws(() => mk(url), { message: 'invalid username or password in opt.url, opt.url[mdb://***]' })
            assert.doesNotThrow(() => mk(url, { useEncryption: false }))
        })
    }

    it('U2 空白、引號與空白類控制字元位於其餘位置者照常建構', function() {
        for (let [user, pw] of [['us er', 'p w'], ['user ', ' pw'], ['user', '"p\'w'], ['us\'er"', '\'pw'], ['user', 'p=w'], ['us\ter', 'p\r\nw'], ['user', 'p\u0085w']]) {
            assert.doesNotThrow(() => mk(`mdb://${enc(user)}:${enc(pw)}`), `${user}:${pw}`)
        }
    })

    it('U3 未加密者不解碼不檢核', function() {
        for (let url of ['mdb://username:p%zz', 'mdb://u%:p%00', 'mdb://:', 'mdb://username:p@w', 'mdb://username:password@host', 'mdb://username:p://w']) {
            assert.doesNotThrow(() => mk(url, { useEncryption: false }), url)
        }
    })

    it('U5 未加密者之帳密段不論形式皆可建構; 加密而帳密段不是帳號:密碼者仍拋出', function() {
        for (let url of ['mdb://', 'mdb://:', 'mdb://a', 'mdb://a:', 'mdb://:b', 'mdb://a:b', 'mdb://a:b:c', 'mdb://a:b:c@h', 'mdb://@', 'mdb://a@h:1']) {
            assert.doesNotThrow(() => mk(url, { useEncryption: false }), url)
        }
        for (let url of ['mdb://', 'mdb://a', 'mdb://a:b:c']) {
            assert.throws(() => mk(url), { message: 'invalid username or password in opt.url, opt.url[mdb://***]' }, url)
        }
        assert.throws(() => mk('mdb://:'), { message: 'invalid username in opt.url, opt.url[mdb://***]' })
        for (let useEncryption of [false, true]) { //只有方言名而沒有://者, 不論是否加密皆拒絕
            assert.throws(() => mk('mdb', { useEncryption }), { message: /^invalid username or password in opt\.url/ })
        }
    })

    it('U3 加密而帳密含未編碼之@或://: 建構時拋出; 改用%40、%3A%2F%2F者照常建構', function() {
        for (let url of ['mdb://username:p@w', 'mdb://user@name:password', 'mdb://username:password@', 'mdb://username:password@host', 'mdb://username:p://w', 'mdb://username:password://']) {
            assert.throws(() => mk(url), { message: 'invalid username or password in opt.url, opt.url[mdb://***]' }, url)
        }
        for (let url of ['mdb://username:p%40w', 'mdb://username:p%3A%2F%2Fw']) {
            assert.doesNotThrow(() => mk(url), url)
        }
    })

    it('U3 不可用之既有寫法訊息不變; 空帳號與空密碼之判定亦不變', function() {
        assert.throws(() => mk('mdb://username:pa:ss'), { message: 'invalid username or password in opt.url, opt.url[mdb://***]' })
        assert.throws(() => mk('mdb://username'), { message: 'invalid username or password in opt.url, opt.url[mdb://***]' })
        assert.throws(() => mk('mdb://:password'), { message: 'invalid username in opt.url, opt.url[mdb://***]' })
        assert.throws(() => mk('mdb://username:'), { message: 'invalid password in opt.url, opt.url[mdb://***]' })
    })

    //本不須編碼之字元(r寫成%72)無從由解碼後之值推得原寫法, 故網址內所寫者亦須遮罩
    for (let raw of ['p%40w%3Ard%259', 'p%40w%3A%72d%259']) {
        it(`U4 網址內所寫者與解碼後者皆遮罩(整批reject、error事件): ${raw}`, async function() {
            let user = 'us er/1'
            let pw = 'p@w:rd%9'
            assert.strictEqual(decodeURIComponent(raw), pw)
            let w = mk(`mdb://${encodeURIComponent(user)}:${raw}`)
            let msgs = []
            w.on('error', (mode, data, msg) => {
                msgs.push(msg)
            })
            let text = `x ${pw} y ${raw} z ${user}:${pw} end`
            let { inst } = mkStubInst({ id: DataTypes.STRING }, () => {
                return { ok: false, error: text }
            })
            let err = null
            await w.select({}, { instance: inst }).catch((e) => {
                err = e
            })
            for (let m of [String((err && err.message) || err), ...msgs]) {
                assert.ok(m.startsWith('x ') && m.endsWith(' end'), m)
                assert.ok(!m.includes(pw) && !m.includes(raw), m)
            }
            assert.strictEqual(msgs.length, 1)
        })
    }

    ;(isWindows() ? describe : describe.skip)('U1、U3 真實Jet', function() {

        let cs = [
            ['@', 'user', 'p@w'],
            [':', 'user', 'p:w'],
            ['/', 'user', 'p/w'],
            ['%', 'user', 'p%41w'],
            ['空白', 'user', 'p w'],
            ['非ASCII', 'user', '密é'],
            ['帳號與密碼皆含特殊字元', 'u@:/ ', '%é@:/'],
            ['引號於中間', 'us\'er', '"p"w'],
            ['空白類控制字元於中間', 'user', 'p\tw\nx'],
        ]
        for (let [nm, user, pw] of cs) {
            it(`U1 密碼含${nm}: 建檔後可重新開啟, 檔案之密碼為解碼後之值`, async function() {
                let fp = path.join(fd, `${cs.findIndex((v) => v[0] === nm)}.mdb`)
                let w = mk(`mdb://${encodeURIComponent(user)}:${encodeURIComponent(pw)}`, { storage: fp })
                assert.strictEqual(await w.createStorage(), 'created')
                await jetOpen({ path: fp, password: `${user}:${pw}` }).execute('CREATE TABLE [users] ([id] TEXT(255) CONSTRAINT [pk] PRIMARY KEY, [name] TEXT(255), [value] DOUBLE)')
                assert.deepStrictEqual(await w.insert({ id: 'a' }), { n: 1, nInserted: 1, ok: 1 })
            })
        }

        //去除分號、空白、引號或截短後之密碼皆開不了
        let diffs = [
            ['user', 'p w', 'user:pw'],
            ['user', ' pw', 'user:pw'],
            ['user ', 'pw', 'user:pw'],
            ['user', '"pw', 'user:pw'],
            ['user', 'p"w', 'user:pw'],
            ['user', 'p@w', 'user:p'],
            ['user', 'p://w', 'user:p'],
        ]
        for (let [k, [user, pw, other]] of diffs.entries()) {
            it(`U1 不同之帳密不得開啟同一檔: ${user}:${pw} 所建者以 ${other} 開不了`, async function() {
                let fp = path.join(fd, `diff${k}.mdb`)
                assert.strictEqual(await mk(`mdb://${enc(user)}:${enc(pw)}`, { storage: fp }).createStorage(), 'created')
                //以指令之結果判定: 連線字串不合規格者openFailed為false而指令仍失敗, 不得當成開得了; 開不了者須為密碼錯誤(3031)
                let open = async (password) => {
                    let r = await jetOpen({ path: fp, password }).run([{ type: 'execute', sql: 'CREATE TABLE [t1] ([id] TEXT(10))' }])
                    return r.ok ? 'ok' : r.results[0].errorCode
                }
                assert.strictEqual(await open(other), 3031)
                assert.strictEqual(await open(`${user}:${pw}`), 'ok')
            })
        }

        it('U2 對照: 引擎確會把所拒收之密碼當成另一個密碼(故須拒收)', async function() {
            for (let [k, [given, actual]] of [['user:pa;', 'user:pa'], ['user:pw ', 'user:pw'], [' user:pw', 'user:pw']].entries()) {
                let fp = path.join(fd, `alias${k}.mdb`)
                await jetOpen({ path: fp, password: given }).create()
                let r = await jetOpen({ path: fp, password: actual }).run([{ type: 'execute', sql: 'CREATE TABLE [t1] ([id] TEXT(10))' }])
                assert.strictEqual(r.ok, true, `${given}: ${r.error}`)
            }
        })

        it('U2 對照: 以引號結尾或含控制字元之密碼, 檔案建得出而以同一密碼開不了(故須拒收)', async function() {
            for (let [k, password] of ['user:pw"', 'user:pw\'', 'user:p\u0001w'].entries()) {
                let fp = path.join(fd, `dead${k}.mdb`)
                await jetOpen({ path: fp, password }).create()
                let r = await jetOpen({ path: fp, password }).run([{ type: 'execute', sql: 'CREATE TABLE [t1] ([id] TEXT(10))' }])
                assert.strictEqual(r.ok, false, JSON.stringify(password))
            }
        })

    })

})
