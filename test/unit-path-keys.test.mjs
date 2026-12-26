import assert from 'assert/strict'
import fs from 'fs'
import path from 'path'
import { importSrc, getSrcDir } from './tools/srcDir.mjs'
import { mkStubInst, DataTypes } from './tools/stubInst.mjs'


//spec: sgud/rule/rulebook_io.md 之 R-PATH-01(欄名不作為路徑字串解析)
//  K1 欄名或主鍵欄名含.時依其完整名稱取值, 不被拆成巢狀路徑, 亦不取到同名巢狀結構之值
//  K2 src內不得以樣板字串或opt.pk作為lodash之get之路徑字串
//  K3(R-PKNAME-01) UPDATE之SET、INSERT之欄位與save之內容比較, 皆以不分大小寫排除與主鍵欄同名之欄, 只有完全相符之主鍵欄可寫入(於INSERT)
//註: Jet之欄名不得含., 故以純函數與替身實例驗證
//已知限制: K2逐行掃描, get之引數跨行書寫者掃不到


describe('unit-path-keys', function() {

    let pk = 'a.b'
    let getCmd = null
    let getPkType = null
    let WOrmMdb = null

    before(async function() {
        getCmd = await importSrc('getCmd.mjs')
        getPkType = (await importSrc('pk.mjs')).getPkType
        WOrmMdb = (await importSrc('WOrmMdb.mjs')).default
    })

    it('K1 getPkType: 取該欄之型別, 不取同名巢狀結構之型別', function() {
        assert.strictEqual(getPkType({ [pk]: { type: { key: 'INTEGER' } } }, pk), 'int')
        assert.strictEqual(getPkType({ [pk]: { type: { key: 'INTEGER' } }, a: { b: { type: { key: 'STRING' } } } }, pk), 'int')
        assert.strictEqual(getPkType({ a: { b: { type: { key: 'STRING' } } } }, pk), 'other')
    })

    it('K1 getInsert、getUpdate: 取該欄之值, 缺該欄者不取同名巢狀結構之值', function() {
        assert.strictEqual(getCmd.getInsert('t', ['id', pk], { id: 'x', [pk]: 1, a: { b: 2 } }), 'INSERT INTO [t] ([id], [a.b]) VALUES (\'x\', 1)')
        assert.strictEqual(getCmd.getInsert('t', ['id', pk], { id: 'x', a: { b: 2 } }), 'INSERT INTO [t] ([id]) VALUES (\'x\')')
        assert.strictEqual(getCmd.getUpdate('t', ['id', pk], { id: 'x', a: { b: 2 } }, 'id', 'x'), null)
    })

    it('K1 主鍵欄名含.: 各函數依該欄讀寫與定位', async function() {
        let w = WOrmMdb({ url: 'mdb://:', cl: 'users', pk })
        let rows = [{ [pk]: 'k1', name: 'old' }, { [pk]: 'k2', name: 'n2' }]
        let { inst, cmds } = mkStubInst({ [pk]: DataTypes.STRING, name: DataTypes.STRING }, (c) => {
            if (c.type !== 'query') {
                return { ok: true, n: 1 }
            }
            let rs = c.sql.includes('WHERE') ? rows.filter((v) => c.sql.includes(`'${v[pk]}'`)) : rows
            return { ok: true, rows: rs }
        })
        let o = { instance: inst }
        let sqls = async (fn) => {
            cmds.length = 0
            let r = await fn()
            return [r, cmds.filter((c) => c.type !== 'query').map((c) => c.sql)]
        }
        let decoy = { a: { b: 'wrong' } }

        assert.deepStrictEqual(await sqls(() => w.insert([{ [pk]: 'k1', ...decoy }, { [pk]: 'k3', ...decoy }], { ...o, returnList: true })), [
            [{ n: 1, nInserted: 0, ok: 1 }, { n: 1, nInserted: 1, ok: 1 }],
            ['INSERT INTO [users] ([a.b]) VALUES (\'k3\')'],
        ])
        assert.deepStrictEqual(await sqls(() => w.save({ [pk]: 'k1', name: 'new', ...decoy }, o)), [
            [{ n: 1, nInserted: 0, nModified: 1, ok: 1 }],
            ['UPDATE [users] SET [name] = \'new\' WHERE [a.b] = \'k1\''],
        ])
        assert.deepStrictEqual(await sqls(() => w.save({ [pk]: 'k1', name: 'old', ...decoy }, o)), [
            [{ n: 1, nInserted: 0, nModified: 0, ok: 1 }],
            [],
        ])
        assert.deepStrictEqual(await sqls(() => w.del({ [pk]: 'k1', ...decoy }, o)), [
            [{ n: 1, nDeleted: 1, ok: 1 }],
            ['DELETE FROM [users] WHERE [a.b] = \'k1\''],
        ])
        assert.deepStrictEqual(await sqls(() => w.delAll({ name: 'n2' }, o)), [
            { n: 1, nDeleted: 1, ok: 1 },
            ['DELETE FROM [users] WHERE [a.b] = \'k2\''],
        ])
        assert.deepStrictEqual(await w.selectByPk('k2', o), rows[1])

        //只有同名巢狀結構而無該欄者為未帶主鍵: 補新主鍵, 不以巢狀之值寫入
        let [r, s] = await sqls(() => w.insertBulk({ ...decoy }, o))
        assert.strictEqual(r.nInserted, 1)
        assert.ok(!s[0].includes('wrong'), s[0])
    })

    it('K3 getUpdate: SET不含任何大小寫形式之主鍵欄', function() {
        assert.strictEqual(getCmd.getUpdate('t', ['id', 'ID', 'Id', 'name'], { id: 'a', ID: 'b', Id: 'c', name: 'n' }, 'id', 'a'), 'UPDATE [t] SET [name] = \'n\' WHERE [id] = \'a\'')
        assert.strictEqual(getCmd.getUpdate('t', ['id', 'ID'], { id: 'a', ID: 'b' }, 'id', 'a'), null)
        assert.strictEqual(getCmd.getUpdate('t', ['idx', 'i', 'id2'], { idx: 1, i: 2, id2: 3 }, 'id', 'a'), 'UPDATE [t] SET [idx] = 1, [i] = 2, [id2] = 3 WHERE [id] = \'a\'', '對照: 只有同名者排除')
    })

    it('K3 以option.instance給予之model有欄名與主鍵只差大小寫者: 任何寫入皆不送出該欄, 主鍵不被改寫', async function() {
        let w = WOrmMdb({ url: 'mdb://:', cl: 'users', pk: 'id' })
        let { inst, cmds } = mkStubInst({ id: DataTypes.STRING, ID: DataTypes.STRING, name: DataTypes.STRING }, (c) => {
            if (c.type !== 'query') {
                return { ok: true, n: 1 }
            }
            let rows = c.sql.includes('\'old\'') ? [{ id: 'old', name: 'n' }] : []
            return { ok: true, count: rows.length, rows }
        })
        let o = { instance: inst }
        let sqls = async (fn) => {
            cmds.length = 0
            let r = await fn()
            return [Array.isArray(r) ? r[0] : r, cmds.filter((c) => c.type !== 'query').map((c) => c.sql)]
        }
        assert.deepStrictEqual(await sqls(() => w.save({ id: 'old', ID: 'new' }, o)), [{ n: 1, nInserted: 0, nModified: 0, ok: 1 }, []])
        assert.deepStrictEqual(await sqls(() => w.save({ id: 'old', ID: 'new', name: 'm' }, o)), [{ n: 1, nInserted: 0, nModified: 1, ok: 1 }, ['UPDATE [users] SET [name] = \'m\' WHERE [id] = \'old\'']])
        let ins = 'INSERT INTO [users] ([id], [name]) VALUES (\'a\', \'m\')'
        assert.deepStrictEqual(await sqls(() => w.save({ id: 'a', ID: 'b', name: 'm' }, o)), [{ n: 1, nInserted: 1, nModified: 0, ok: 1 }, [ins]])
        assert.deepStrictEqual(await sqls(() => w.insert({ id: 'a', ID: 'b', name: 'm' }, o)), [{ n: 1, nInserted: 1, ok: 1 }, [ins]])
        assert.deepStrictEqual(await sqls(() => w.insertBulk({ id: 'a', ID: 'b', name: 'm' }, o)), [{ n: 1, nInserted: 1, ok: 1 }, [ins]])
    })

    it('K2 原始碼不以樣板字串或opt.pk作為get之路徑字串', function() {
        let re = /\bget\([^()[\]]*(?:\([^()]*\))?[^()[\]]*,\s*(?:`|opt\.pk\b|pk\b)/
        assert.ok(re.test('get(v, opt.pk)') && re.test('get(f(r), opt.pk)') && re.test('get(r, `a.b`)') && !re.test('get(v, [opt.pk])') && !re.test('get(v, [\'a\', opt.pk])'), '樣式須分得出兩者')
        let n = 0
        for (let f of fs.readdirSync(getSrcDir())) {
            fs.readFileSync(path.join(getSrcDir(), f), 'utf8').split(/\r?\n/).forEach((line, i) => {
                n += /\bget\(/.test(line) ? 1 : 0
                assert.ok(!re.test(line.replace(/\/\/.*$/, '')), `${f}:${i + 1} ${line.trim()}`)
            })
        }
        assert.ok(n > 10, '須掃到get之站點')
    })

})
