import fs from 'fs'
import path from 'path'
import { getSrcDir, importSrc } from './tools/srcDir.mjs'


//位元組值與二進位欄(R-BYTES)各測試檔之共用層, 不含測試案例
//夾具: 由worm_def.mdb(加密者worm_encryption_def.mdb)複製至test/_tmp/<案名>/, 資料表與model於此建立, 不改動套件根與test/assets之檔


//表bt之各欄: 二進位欄四種, 他型欄, 以及宣告與Jet欄型不符者(宣告為二進位而Jet為文字)
const SQL_BT = `CREATE TABLE [bt] ([id] TEXT(255) CONSTRAINT [pk] PRIMARY KEY, [blo] LONGBINARY, [vbi] VARBINARY(20), [img] IMAGE, [fbi] BINARY(4),
[str] TEXT(255), [txt] MEMO, [itg] LONG, [dbl] DOUBLE, [dec] DECIMAL(18,4), [dat] DATETIME, [dao] DATETIME, [boo] BIT, [jsn] MEMO, [mblo] MEMO, [msb] TEXT(255))`.replace(/\n/g, ' ')

const MODEL_BT = `module.exports = (sequelize, DataTypes) => sequelize.define('bt', {
    id: { type: DataTypes.STRING, primaryKey: true, allowNull: false },
    blo: { type: DataTypes.BLOB },
    vbi: { type: DataTypes.STRING(20).BINARY },
    img: { type: 'IMAGE' },
    fbi: { type: DataTypes.CHAR(4).BINARY },
    str: { type: DataTypes.STRING },
    txt: { type: DataTypes.TEXT },
    itg: { type: DataTypes.INTEGER },
    dbl: { type: DataTypes.DOUBLE },
    dec: { type: DataTypes.DECIMAL },
    dat: { type: DataTypes.DATE },
    dao: { type: DataTypes.DATEONLY },
    boo: { type: DataTypes.BOOLEAN },
    jsn: { type: DataTypes.JSON },
    mblo: { type: DataTypes.BLOB },
    msb: { type: DataTypes.STRING.BINARY },
}, { tableName: 'bt' })
`


/**
 * 建立測試用之mdb、model與操作實例
 *
 * @param {String} nm 輸入案名，作為test/_tmp/下之資料夾名
 * @param {Object} [opt={}] 輸入設定物件
 * @param {Boolean} [opt.enc=false] 輸入是否使用加密檔
 * @param {String} [opt.sql=SQL_BT] 輸入建表語句
 * @param {String} [opt.model=MODEL_BT] 輸入model檔內容
 * @returns {Promise} 回傳Promise，resolve回傳{w,evs,run,raw,clean}，evs為已發出之事件，run送出原始語句，raw由Jet直接取回各列(二進位欄為hex字串)
 */
async function setupBytes(nm, opt = {}) {
    let { enc = false, sql = SQL_BT, model = MODEL_BT } = opt
    let fd = path.resolve(`./test/_tmp/${nm}`)
    fs.rmSync(fd, { recursive: true, force: true })
    fs.mkdirSync(path.join(fd, 'models'), { recursive: true })
    let fp = path.join(fd, 't.mdb')
    fs.copyFileSync(enc ? './test/assets/worm_encryption_def.mdb' : './test/assets/worm_def.mdb', fp)
    fs.writeFileSync(path.join(fd, 'models', 'bt.js'), model, 'utf8')

    //jet, 直接操作Jet, 供建表與核對存入內容, 不經受測之WOrmMdb
    let { default: jetOpen } = await importSrc('jet.mjs')
    let jet = jetOpen({ path: fp, password: enc ? 'username:password' : '' })
    await jet.execute(sql)

    let { default: WOrmMdb } = await importSrc('WOrmMdb.mjs')
    let mk = (ext = {}) => {
        let w = WOrmMdb({ url: enc ? 'mdb://username:password' : 'mdb://:', useEncryption: enc, db: 'worm', cl: 'bt', fdModels: path.join(fd, 'models'), storage: fp, ...ext })
        let evs = []
        w.on('change', (mode, data, res) => {
            evs.push({ ev: 'change', mode, data, res })
        })
        w.on('error', (mode, data, err) => {
            evs.push({ ev: 'error', mode, data, err })
        })
        return { w, evs }
    }
    let run = async (sqls) => {
        let r = await jet.run(sqls.map((s) => {
            return { type: /^select/i.test(s) ? 'query' : 'execute', sql: s }
        }))
        if (!r.ok) {
            throw new Error(r.error)
        }
        return r.results
    }

    return {
        ...mk(),
        mk,
        run,

        //raw, 執行檔對二進位欄輸出base64, 於此轉為hex; 以欄名明列, 不依賴受測之判定
        raw: async (cols = ['blo', 'vbi', 'img', 'fbi']) => {
            let [r] = await run(['SELECT * FROM [bt]'])
            return Object.fromEntries(r.rows.map((v) => {
                let o = { ...v }
                for (let c of cols) {
                    if (typeof o[c] === 'string') {
                        o[c] = Buffer.from(o[c], 'base64').toString('hex')
                    }
                }
                return [v.id, o]
            }))
        },
        clean: () => {
            fs.rmSync(fd, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
        },
    }
}


//四條寫入路徑: insert、insertBulk、save新增、save更新(先建立只有主鍵之列)
const PATHS = ['insert', 'insertBulk', 'save新增', 'save更新']


/**
 * 以指定路徑寫入各列，回傳{res}或{err}
 */
async function writeBy(w, run, p, rows) {
    if (p === 'save更新') {
        await run(rows.map((v) => {
            return `INSERT INTO [bt] ([id]) VALUES ('${v.id}')`
        }))
    }
    let fn = p.startsWith('save') ? 'save' : p
    return w[fn](rows).then((res) => {
        return { res }
    }, (err) => {
        return { err: typeof err === 'string' ? err : err.message }
    })
}


//位元組值, 各值所指之範圍與其應存之hex由此明列; 型別陣列者以小端序(x86)
function getBytesCases() {
    let u8 = (vs) => {
        return new Uint8Array(vs)
    }
    let sab = new SharedArrayBuffer(4)
    new Uint8Array(sab).set([9, 0, 255, 8])
    let cs = [
        ['Buffer', Buffer.from([1, 2, 3]), '010203'],
        ['Buffer(含00與FF)', Buffer.from([0, 255, 0, 255, 0]), '00ff00ff00'],
        ['Buffer(長度0)', Buffer.alloc(0), ''],
        ['Buffer(偶數長度)', Buffer.from([0, 0x61, 0xd8, 0]), '0061d800'],
        ['Buffer(池內子範圍)', Buffer.from([7, 0, 255, 7]).subarray(1, 3), '00ff'],
        ['Uint8Array', u8([1, 2, 3]), '010203'],
        ['Uint8Array(子範圍)', new Uint8Array(u8([7, 0, 255, 7]).buffer, 1, 2), '00ff'],
        ['Uint8Array(長度0)', u8([]), ''],
        ['Uint8ClampedArray', new Uint8ClampedArray([0, 255]), '00ff'],
        ['Int8Array', new Int8Array([-1, 1]), 'ff01'],
        ['Uint16Array', new Uint16Array([1, 65535]), '0100ffff'],
        ['Int16Array', new Int16Array([-2]), 'feff'],
        ['Uint32Array', new Uint32Array([1]), '01000000'],
        ['Int32Array', new Int32Array([-1]), 'ffffffff'],
        ['Float32Array', new Float32Array([1]), '0000803f'],
        ['Float64Array', new Float64Array([1]), '000000000000f03f'],
        ['BigInt64Array', new BigInt64Array([5n]), '0500000000000000'],
        ['BigUint64Array', new BigUint64Array([255n]), 'ff00000000000000'],
        ['DataView', new DataView(u8([7, 0, 255, 7]).buffer, 1, 2), '00ff'],
        ['DataView(長度0)', new DataView(u8([7, 0]).buffer, 1, 0), ''],
        ['ArrayBuffer', u8([1, 0, 255]).buffer, '0100ff'],
        ['ArrayBuffer(長度0)', new ArrayBuffer(0), ''],
        ['SharedArrayBuffer', sab, '0900ff08'],
        ['SharedArrayBuffer(長度0)', new SharedArrayBuffer(0), ''],
        ['Uint8Array(SharedArrayBuffer之子範圍)', new Uint8Array(sab, 1, 2), '00ff'],
    ]
    if (typeof globalThis.Float16Array === 'function') {
        cs.push(['Float16Array', new globalThis.Float16Array([1]), '003c'])
    }
    return cs
}


//可存入二進位欄之字串與陣列
const TEXT_CASES = [
    ['字串', 'abc', '616263'],
    ['字串(中文)', '中文', 'e4b8ade69687'],
    ['字串(增補平面)', '\u{1f600}', 'f09f9880'],
    ['字串(含NUL與單引號)', 'a\u0000\'b', '61002762'],
    ['字串(空)', '', ''],
    ['字串(形似base64)', 'AP8B', '41503842'],
    ['陣列', [1, 2, 255], '0102ff'],
    ['陣列(空)', [], ''],
    ['陣列(低8位元)', [300, -1, 1.5], '2cff01'],
]


export { setupBytes, writeBy, getBytesCases, TEXT_CASES, PATHS, getSrcDir, importSrc }
