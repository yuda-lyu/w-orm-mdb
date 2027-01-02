import assert from 'assert/strict'
import { isWindows } from './unit-setup.mjs'
import { setupBytes, writeBy, PATHS } from './unit-bytes-setup.mjs'


//spec: rulebook_valform.md之R-VALFORM, 以真實Jet逐格驗: 拒絕者不寫入任何一筆, 有可寫入之形式者存入之內容; 判定之細節見unit-valform
//格: 值之種類 × 欄型(文字、長文字、JSON、整數、倍精度、布林、日期、宣告為二進位而於Jet為文字) × 寫入路徑(insert、insertBulk、save新增、save更新)


class Plain {
    constructor() {
        this.a = 1
    }
}
let texted = (s) => ({ toString: () => s })

//COLS, 非二進位欄
const COLS = ['str', 'txt', 'jsn', 'itg', 'dbl', 'boo', 'dat', 'mblo']

//REFUSED, 於各欄皆拒絕者
const REFUSED = [
    [{ a: 1 }, 'an object'],
    [Object.assign(Object.create(null), { a: 1 }), 'an object'],
    [new Plain(), 'an object'],
    [new Map([['k', 1]]), 'an object'],
    [new Set([1]), 'an object'],
    [Promise.resolve(1), 'an object'],
    [[], 'an array'],
    [[12], 'an array'], //改前於整數欄存入12
    [[1, 2], 'an array'], //改前於整數欄存入12, 於日期欄存入當年之1月2日
    [() => 5, 'a function'],
    [Symbol('s'), 'a symbol'],
]

//KEPT, 照舊存入者: [值, {欄: 由Jet取回之值}]
const KEPT = [
    ['abc', { str: 'abc', txt: 'abc', jsn: 'abc', mblo: 'abc' }],
    ['{"a":1}', { jsn: '{"a":1}' }],
    [5, { str: '5', itg: 5, dbl: 5, boo: true }],
    [1.5, { dbl: 1.5, jsn: '1.5' }],
    [-0, { itg: 0, str: '0' }],
    [NaN, { str: null, itg: null, dbl: null }],
    [Infinity, { str: null, dbl: null }],
    [12n, { str: '12', itg: 12 }],
    [true, { boo: true, itg: -1 }],
    [false, { boo: false, itg: 0 }],
    [null, { str: null, itg: null, jsn: null }],
    [undefined, { str: null, itg: null, jsn: null }],
    [new Date(2026, 5, 15, 12, 30, 45), { dat: '2026-06-15T12:30:45' }],
    [new String('abc'), { str: 'abc', jsn: 'abc' }], // eslint-disable-line no-new-wrappers
    [new Number(5), { str: '5', itg: 5 }], // eslint-disable-line no-new-wrappers
    [new Boolean(true), { str: 'true' }], // eslint-disable-line no-new-wrappers
    [texted('1.25'), { dbl: 1.25 }],
    [texted('2026-06-15T12:30:45'), { dat: '2026-06-15T12:30:45' }],
]


if (isWindows()) {
    describe('unit-valform-jet', function() {
        let env = null
        before(async function() {
            env = await setupBytes('valform-jet')
        })
        after(function() {
            env.clean()
        })
        beforeEach(async function() {
            await env.run(['DELETE FROM [bt]'])
            env.evs.length = 0
        })

        //bads, 各拒絕之格: [欄, 值, 種類]; 有自己之文字寫法者只於文字欄拒絕
        let bads = [
            ...REFUSED.flatMap(([v, what]) => COLS.map((c) => [c, v, what])),
            ...[texted('x'), new URL('http://a.b/'), /a/g, new Error('m')].flatMap((v) => ['str', 'txt', 'jsn', 'mblo'].map((c) => [c, v, 'an object'])),
        ]

        for (let p of PATHS) {

            it(`${p}: 沒有可寫入之形式者拒絕, 不寫入`, async function() {
                if (p.startsWith('save')) {
                    let bUpd = p === 'save更新'
                    let r = await writeBy(env.w, env.run, p, [...bads.map(([c, v], k) => ({ id: `k${k}`, [c]: v })), { id: 'good', str: 'g' }])
                    assert.deepEqual(r.res, [
                        ...bads.map(([c, , what], k) => ({ n: 1, nInserted: 0, nModified: 0, ok: 0, err: `invalid data: ${what} can not be stored at [data[${k}].${c}]` })),
                        { n: 1, nInserted: bUpd ? 0 : 1, nModified: bUpd ? 1 : 0, ok: 1 },
                    ])
                    let raws = await env.raw([])
                    assert.equal(raws.good.str, 'g')
                    assert.equal(Object.keys(raws).length, bUpd ? bads.length + 1 : 1)
                    if (bUpd) {
                        for (let [k, [c]] of bads.entries()) {
                            assert.equal(raws[`k${k}`][c], c === 'boo' ? false : null, `${k} ${c}`)
                        }
                    }
                    return
                }
                for (let [c, v, what] of bads) {
                    env.evs.length = 0
                    let r = await writeBy(env.w, env.run, p, [{ id: 'good', str: 'g' }, { id: 'bad', [c]: v }])
                    assert.deepEqual(r, { err: `invalid data: ${what} can not be stored at [data[1].${c}]` })
                    assert.deepEqual(env.evs.map((e) => [e.ev, e.mode]), [['error', p]])
                }
                assert.deepEqual(await env.raw([]), {})
            })

            it(`${p}: 有可寫入之形式者照舊存入`, async function() {
                let cells = KEPT.flatMap(([v, o]) => Object.entries(o).map(([c, ans]) => ({ c, v, ans })))
                let r = await writeBy(env.w, env.run, p, cells.map(({ c, v }, k) => ({ id: `k${k}`, [c]: v })))
                assert.equal(r.err, undefined)
                let raws = await env.raw([])
                for (let [k, { c, ans }] of cells.entries()) {
                    assert.equal(raws[`k${k}`][c], ans, `${k} ${c}`)
                }
            })

        }

        it('JSON欄: 自行JSON.stringify者存為文字, 讀回為文字', async function() {
            let v = { a: [1, 'x'], b: null }
            await env.w.insert({ id: 'a', jsn: JSON.stringify(v) })
            let [r] = await env.w.select({ id: 'a' })
            assert.equal(r.jsn, JSON.stringify(v))
            assert.deepEqual(JSON.parse(r.jsn), v)
        })

        it('條件值為物件或陣列者由條件檢核拒絕, 不視為沒有條件', async function() {
            await env.run(['INSERT INTO [bt] ([id], [str], [jsn]) VALUES (\'a\', \'[object Object]\', \'[object Object]\')'])
            for (let c of ['str', 'jsn']) {
                for (let v of [{}, { $eq: {} }, { $ne: {} }, { $in: [{}] }, { $nin: [{}] }, { $eq: [1] }, { $gt: new Map() }, { $eq: () => 1 }, { $eq: new URL('http://a.b/') }]) {
                    for (let fn of ['select', 'delAll']) {
                        await assert.rejects(env.w[fn]({ [c]: v }), /^Error: invalid find: /, `${fn} ${c}`)
                    }
                }
            }
            assert.equal(Object.keys(await env.raw([])).length, 1)
        })

    })
}
