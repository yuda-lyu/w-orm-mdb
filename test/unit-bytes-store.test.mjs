import assert from 'assert/strict'
import { isWindows } from './unit-setup.mjs'
import { setupBytes, writeBy, getBytesCases, TEXT_CASES, PATHS } from './unit-bytes-setup.mjs'


//spec: rulebook_bytes.md之R-BYTES(二進位欄之存取)
//  B1 二進位欄收到Buffer、型別陣列、DataView、ArrayBuffer、SharedArrayBuffer時, 以其所指範圍之位元組存入; insert、insertBulk、save新增、save更新四條路徑相同
//  B2 select與selectByPk讀回為Buffer, 逐位元組相同; null仍為null
//  B3 二進位欄之字串以UTF-8、數字陣列以各元素之低8位元存入
//  B4 save對二進位欄以位元組比較, 相同者nModified為0
//  B5 二進位欄不可作為select與delAll之條件, 明確拒收
//  B6 一列內二進位欄合計逾1500000位元組者明確失敗, 訊息寫明欄位位置與上限, 不寫入; 逾欄寬者由Jet拒絕, 不截斷
//  B7 加密檔與未加密檔相同
//應存之hex由unit-bytes-setup.mjs明列, 存入內容由Jet直接取回核對(raw), 不以受測之讀取結果互證


const LEN_MAX = 1500000

//二進位欄四種: LONGBINARY、VARBINARY(20)、IMAGE, 另BINARY(4)為固定長度(不足者由Jet補00)故不納入逐值比對
const COLS = ['blo', 'vbi', 'img']

//各路徑之成功回傳(n筆)
const okRes = (p, n) => {
    if (p === 'save新增') {
        return Array.from({ length: n }, () => {
            return { n: 1, nInserted: 1, nModified: 0, ok: 1 }
        })
    }
    if (p === 'save更新') {
        return Array.from({ length: n }, () => {
            return { n: 1, nInserted: 0, nModified: 1, ok: 1 }
        })
    }
    return { n, nInserted: n, ok: 1 }
}


if (isWindows()) {
    for (let enc of [false, true]) {
        let lb = enc ? '加密檔' : '未加密檔'

        describe(`unit-bytes-store ${lb}`, function() {
            let env = null
            before(async function() {
                env = await setupBytes(`bytes-store${enc ? '-enc' : ''}`, { enc })
            })
            after(function() {
                env.clean()
            })
            beforeEach(async function() {
                await env.run(['DELETE FROM [bt]'])
                env.evs.length = 0
            })

            for (let p of PATHS) {

                it(`B1、B2、B3 ${p}: 各種位元組值、字串與數字陣列存入三種二進位欄, 逐位元組相同`, async function() {
                    let cs = [...getBytesCases(), ...TEXT_CASES]
                    let rows = cs.map(([, v], k) => {
                        return { id: `k${k}`, blo: v, vbi: v, img: v }
                    })
                    let r = await writeBy(env.w, env.run, p, rows)

                    //寫入成功, 事件為change恰一次, save新增者另有各筆之insert事件
                    assert.equal(r.err, undefined)
                    assert.deepEqual(r.res, okRes(p, cs.length))
                    assert.deepEqual(env.evs.map((e) => {
                        return [e.ev, e.mode]
                    }), [
                        ...(p === 'save新增' ? cs : []).map(() => {
                            return ['change', 'insert']
                        }),
                        ['change', p.startsWith('save') ? 'save' : p],
                    ])

                    //B1、B3: Jet內之位元組
                    let raws = await env.raw()
                    for (let [k, [nm, , hex]] of cs.entries()) {
                        for (let c of COLS) {
                            assert.equal(raws[`k${k}`][c], hex, `${nm}存入${c}`)
                        }
                    }

                    //B2: select讀回為Buffer
                    let rs = await env.w.select()
                    let kp = Object.fromEntries(rs.map((v) => {
                        return [v.id, v]
                    }))
                    assert.equal(rs.length, cs.length)
                    for (let [k, [nm, , hex]] of cs.entries()) {
                        for (let c of COLS) {
                            assert.equal(Buffer.isBuffer(kp[`k${k}`][c]), true, `${nm}由${c}讀回為Buffer`)
                            assert.equal(kp[`k${k}`][c].toString('hex'), hex, `${nm}由${c}讀回`)
                        }
                    }
                })

            }

            it('B2 selectByPk與帶條件之select讀回相同之Buffer, null仍為null, 他欄不受影響', async function() {
                await env.w.insert([
                    { id: 'a', blo: Buffer.from([0, 255, 1]), vbi: null, str: 'YQA=', itg: 5, mblo: 'YQA=' },
                    { id: 'b', blo: Buffer.alloc(0), str: 'x' },
                ])
                let a = await env.w.selectByPk('a')
                assert.deepEqual(a.blo, Buffer.from([0, 255, 1]))
                assert.equal(a.vbi, null)

                //文字欄之內容形似base64者仍為文字, 宣告為二進位而於Jet為文字者亦同
                assert.equal(a.str, 'YQA=')
                assert.equal(a.mblo, 'YQA=')
                assert.equal(a.itg, 5)
                assert.deepEqual(await env.w.select({ str: 'YQA=' }), [a])
                assert.deepEqual((await env.w.select({ id: 'b' }))[0].blo, Buffer.alloc(0))
            })

            it('B4 save相同之位元組不寫入, 不同者寫入', async function() {
                await env.w.insert([{ id: 'a', blo: Buffer.from([1, 0, 255]), vbi: Buffer.alloc(0), str: 'x' }])
                let save = async (o) => {
                    let [r] = await env.w.save([{ id: 'a', ...o }])
                    return r
                }
                let same = { n: 1, nInserted: 0, nModified: 0, ok: 1 }
                let diff = { n: 1, nInserted: 0, nModified: 1, ok: 1 }

                //同位元組, 不論所給之形式
                assert.deepEqual(await save({ blo: Buffer.from([1, 0, 255]), vbi: Buffer.alloc(0), str: 'x' }), same)
                assert.deepEqual(await save({ blo: new Uint8Array([1, 0, 255]) }), same)
                assert.deepEqual(await save({ blo: [1, 0, 255] }), same)
                assert.deepEqual(await save({ vbi: '' }), same)

                //不同位元組
                assert.deepEqual(await save({ blo: Buffer.from([1, 0, 254]) }), diff)
                assert.deepEqual(await save({ blo: Buffer.from([1, 0]) }), diff)
                assert.deepEqual(await save({ blo: 'AQA=' }), diff)
                assert.deepEqual(await save({ blo: null }), diff)
                assert.deepEqual(await save({ blo: null }), same)
                assert.deepEqual(await save({ vbi: null }), diff)
                let raws = await env.raw()
                assert.equal(raws.a.blo, null)
                assert.equal(raws.a.vbi, null)
                assert.equal(raws.a.str, 'x')
            })

            it('B4 同批同主鍵依序生效, 後者之位元組為最後內容', async function() {
                let rs = await env.w.save([
                    { id: 'a', blo: Buffer.from([1]) },
                    { id: 'a', blo: Buffer.from([2, 0]) },
                    { id: 'a', str: 'x' },
                ])
                assert.deepEqual(rs.map((r) => {
                    return [r.nInserted, r.nModified, r.ok]
                }), [[1, 0, 1], [0, 1, 1], [0, 1, 1]])
                let raws = await env.raw()
                assert.equal(raws.a.blo, '0200')
                assert.equal(raws.a.str, 'x')
            })

            it('B5 二進位欄為條件者拒收且不刪除, 他欄條件照常', async function() {
                await env.w.insert([{ id: 'a', blo: Buffer.from([1]), vbi: Buffer.from([1]), str: 'x' }])
                for (let c of ['blo', 'vbi', 'img', 'fbi']) {
                    for (let v of ['AQ==', null, { $ne: 'x' }]) {
                        for (let fn of ['select', 'delAll']) {
                            await assert.rejects(env.w[fn]({ [c]: v }), (e) => {
                                return e.message === `invalid find: column type BLOB is not supported at [find.${c}]`
                            }, `${fn} ${c} ${JSON.stringify(v)}`)
                        }
                    }
                }
                assert.equal((await env.w.select()).length, 1)
                assert.deepEqual(await env.w.delAll({ str: 'x' }), { n: 1, nDeleted: 1, ok: 1 })
            })

        })

    }

    describe('unit-bytes-store 上限', function() {
        let env = null
        before(async function() {
            env = await setupBytes('bytes-store-max')
        })
        after(function() {
            env.clean()
        })
        beforeEach(async function() {
            await env.run(['DELETE FROM [bt]'])
            env.evs.length = 0
        })

        //big, 各位置之值皆不同週期, 搬移或截斷即不同
        let big = (n) => {
            let b = Buffer.alloc(n)
            for (let i = 0; i < n; i++) {
                b[i] = (i * 7 + (i >> 8)) & 255
            }
            return b
        }

        for (let p of PATHS) {

            it(`B6 ${p}: 合計恰為上限者可存且讀回相同, 逾1位元組者明確失敗且不寫入`, async function() {
                let b = big(LEN_MAX)
                let r = await writeBy(env.w, env.run, p, [{ id: 'a', blo: b.subarray(0, LEN_MAX - 10), vbi: b.subarray(0, 10) }])
                assert.deepEqual(r.res, okRes(p, 1))
                let v = await env.w.selectByPk('a')
                assert.equal(v.blo.equals(b.subarray(0, LEN_MAX - 10)), true)
                assert.equal(v.vbi.equals(b.subarray(0, 10)), true)

                //逾1位元組, 訊息指出其中最長之欄
                await env.run(['DELETE FROM [bt]'])
                r = await writeBy(env.w, env.run, p, [{ id: 'b', blo: b.subarray(0, LEN_MAX - 9), vbi: b.subarray(0, 10) }])
                let msg = 'invalid data: bytes are too long at [data[0].blo], at most 1500000 bytes in one row'
                if (p.startsWith('save')) {
                    assert.deepEqual(r.res, [{ n: 1, nInserted: 0, nModified: 0, ok: 0, err: msg }])
                }
                else {
                    assert.equal(r.err, msg)
                }
                let raws = await env.raw()
                assert.deepEqual(Object.keys(raws), p === 'save更新' ? ['b'] : [])
                assert.deepEqual(Object.values(raws).map((x) => x.blo), p === 'save更新' ? [null] : [])
            })

            it(`B6 ${p}: 逾欄寬者由Jet拒絕, 不截斷後存入`, async function() {
                let r = await writeBy(env.w, env.run, p, [{ id: 'a', vbi: big(21) }])
                if (p.startsWith('save')) {
                    assert.equal(r.res[0].ok, 0)
                    assert.match(r.res[0].err, /^The field is too small to accept/)
                }
                else {
                    assert.match(r.err, /^The field is too small to accept/)
                }
                let raws = await env.raw()
                assert.deepEqual(Object.keys(raws), p === 'save更新' ? ['a'] : [])
                assert.deepEqual(Object.values(raws).map((x) => x.vbi), p === 'save更新' ? [null] : [])
            })

        }

        it('已知限制: BINARY(4)為固定長度, 不足者由Jet補00', async function() {
            await env.w.insert([{ id: 'a', fbi: Buffer.from([1, 2]) }, { id: 'b', fbi: Buffer.from([1, 2, 3, 4]) }])
            assert.deepEqual((await env.w.selectByPk('a')).fbi, Buffer.from([1, 2, 0, 0]))
            assert.deepEqual((await env.w.selectByPk('b')).fbi, Buffer.from([1, 2, 3, 4]))
        })

    })

}
