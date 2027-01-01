import assert from 'assert/strict'
import { isWindows } from './unit-setup.mjs'
import { setupBytes, writeBy, PATHS } from './unit-bytes-setup.mjs'


//spec: rulebook_bytes.md之R-BYTES, 以真實Jet逐格驗Blob與位元組值之來源
//  R-BYTES-02 本套件不執行model之setter、hook與預設值, 以所給之值判定與存入: 三者所設之Blob與位元組值不進入資料庫, 所給者照存, 未給者為空值
//  R-BYTES-02 所給之Blob一律拒絕; 所給之位元組值於二進位欄存其位元組, 於文字欄與數值欄拒絕
//格: 來源(所給、setter、hook、預設值) × 值(Blob、Uint8Array、ArrayBuffer、Buffer) × 欄型(二進位、文字、數值) × 寫入路徑(insert、insertBulk、save新增、save更新) = 192


//VALS, 各值之程式碼(model檔內亦以之產生)與其位元組之hex, Blob不可存入
const VALS = {
    blob: ['new Blob([\'ab\'])', null],
    u8: ['new Uint8Array([1, 2, 3])', '010203'],
    ab: ['new Uint8Array([1, 2, 3]).buffer', '010203'],
    buf: ['Buffer.from([1, 2, 3])', '010203'],
}
//COLS, 各欄型之[sequelize型別, Jet型別, 所給之一般值, 該值由Jet取回者]
const COLS = {
    bin: ['BLOB', 'LONGBINARY', 'x', '78'],
    text: ['STRING', 'TEXT(20)', 'x', 'x'],
    num: ['DOUBLE', 'DOUBLE', 7, 7],
}
const HOOKS = ['beforeValidate', 'afterValidate', 'beforeCreate', 'beforeUpdate', 'beforeSave', 'beforeUpsert', 'beforeBulkCreate', 'beforeBulkUpdate']


//cells, 各值 × 各欄型
let cells = Object.keys(VALS).flatMap((v) => Object.keys(COLS).map((c) => [v, c]))


//各來源各格一欄: given_<值>_<欄型>等, 預設值另有不以函數給予者(const_); __ran記錄model內之各函數執行之次數
let mkModel = () => {
    let fs = {
        given: () => '',
        set: (k, code) => `, set() { ran('setter'); this.setDataValue('${k}', ${code}) }`,
        hook: () => '',
        def: (k, code) => `, defaultValue: () => { ran('default'); return ${code} }`,
        const: (k, code) => `, defaultValue: ${code}`,
    }
    let ls = Object.entries(fs).flatMap(([s, f]) => cells.map(([v, c]) => `${s}_${v}_${c}: { type: DataTypes.${COLS[c][0]}${f(`${s}_${v}_${c}`, VALS[v][0])} }`))
    let sets = cells.map(([v, c]) => `o.hook_${v}_${c} = ${VALS[v][0]}`)
    return `
let ran = (k) => {
    globalThis.__ran.push(k)
}
let hook = (os) => {
    ran('hook')
    for (let o of [os].flat()) {
        ${sets.join('\n        ')}
    }
}
module.exports = (sequelize, DataTypes) => sequelize.define('bt', {
    id: { type: DataTypes.STRING, primaryKey: true, allowNull: false },
    ${ls.join(',\n    ')}
}, { tableName: 'bt', hooks: { ${HOOKS.map((k) => `${k}: hook`).join(', ')} } })
`
}
let sql = `CREATE TABLE [bt] ([id] TEXT(255) CONSTRAINT [pk] PRIMARY KEY, ${['given', 'set', 'hook', 'def', 'const'].flatMap((s) => cells.map(([v, c]) => `[${s}_${v}_${c}] ${COLS[c][1]}`)).join(', ')})`


if (isWindows()) {
    describe('unit-bytes-source', function() {
        let env = null
        before(async function() {
            globalThis.__ran = []
            env = await setupBytes('bytes-source', { sql, model: mkModel() })
        })
        after(function() {
            delete globalThis.__ran
            env.clean()
        })

        for (let p of PATHS) {
            describe(p, function() {
                let raws = null //setter、hook與預設值之各欄同一列寫入
                let out = null
                let bins = ['set', 'hook', 'def', 'const'].flatMap((s) => cells.filter(([, c]) => c === 'bin').map(([v]) => `${s}_${v}_bin`))
                before(async function() {
                    await env.run(['DELETE FROM [bt]'])
                    globalThis.__ran.length = 0
                    env.evs.length = 0
                    let row = { id: 'a' }
                    for (let s of ['set', 'hook']) {
                        for (let [v, c] of cells) {
                            row[`${s}_${v}_${c}`] = COLS[c][2]
                        }
                    }
                    out = await writeBy(env.w, env.run, p, [row])
                    raws = await env.raw(bins)
                })

                it('該列寫入成功, model內之setter、hook與預設值之函數執行0次, change事件之數據為所給之欄位', function() {
                    assert.equal(out.err, undefined)
                    assert.equal([out.res].flat()[0].ok, 1)
                    assert.deepEqual(globalThis.__ran, [])
                    assert.deepEqual(env.evs.map((e) => e.ev).filter((v) => v === 'error'), [])
                    assert.deepEqual(Object.keys(env.evs[0].data[0]).sort(), ['id', ...cells.flatMap(([v, c]) => [`set_${v}_${c}`, `hook_${v}_${c}`])].sort())
                })

                for (let [v, c] of cells) {
                    it(`setter, ${v}, ${c}: 存入所給之值`, function() {
                        assert.equal(raws.a[`set_${v}_${c}`], COLS[c][3])
                    })
                    it(`hook, ${v}, ${c}: 存入所給之值`, function() {
                        assert.equal(raws.a[`hook_${v}_${c}`], COLS[c][3])
                    })
                    it(`預設值, ${v}, ${c}: 未給者為空值, 預設值不論是否為函數`, function() {
                        assert.deepEqual([raws.a[`def_${v}_${c}`], raws.a[`const_${v}_${c}`]], [null, null])
                    })
                    it(`所給, ${v}, ${c}: ${c === 'bin' && v !== 'blob' ? '存入其位元組' : '拒絕, 不寫入'}`, async function() {
                        await env.run(['DELETE FROM [bt]'])
                        let k = `given_${v}_${c}`
                        let r = await writeBy(env.w, env.run, p, [{ id: 'a', [k]: (0, eval)(`(${VALS[v][0]})`) }]) // eslint-disable-line no-eval
                        let rs = await env.raw([k])
                        let err = p.startsWith('save') ? r.res?.[0].err : r.err
                        if (c === 'bin' && v !== 'blob') {
                            assert.equal(err, undefined)
                            assert.equal(rs.a[k], VALS[v][1])
                            return
                        }
                        assert.equal(err, `invalid data: ${v === 'blob' ? 'a Blob' : 'bytes'} can not be stored at [data[0].${k}]`)
                        assert.deepEqual(Object.values(rs).map((x) => [x.id, x[k]]), p === 'save更新' ? [['a', null]] : [])
                    })
                }
            })
        }

    })
}
