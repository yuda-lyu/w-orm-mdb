import assert from 'assert'
import fs from 'fs'
import path from 'path'
import ensureBins from '../src/ensureBins.mjs'


//本檔只驗src/ensureBins.mjs與wsemi fsEnsureBins之接線(制式規格E2: opt原樣交callerOpt); opt各鍵之檢測由wsemi測試
describe('unit-ensureBinsOpt', function() {

    let fdt = path.resolve('test/_tmp/unit-ensureBinsOpt')
    let envKeys = ['W_BIN_CACHE', 'W_BIN_MIRROR', 'W_BIN_OFFLINE']
    let envOri = {}

    //離線且快取為空: 未被拒收者止於E_OFFLINE_MISSING, 不會下載
    before(function() {
        for (let k of envKeys) {
            envOri[k] = process.env[k]
            delete process.env[k]
        }
        process.env.W_BIN_CACHE = fdt
        process.env.W_BIN_OFFLINE = '1'
    })

    after(function() {
        for (let k of envKeys) {
            if (envOri[k] === undefined) {
                delete process.env[k]
            }
            else {
                process.env[k] = envOri[k]
            }
        }
        fs.rmSync(fdt, { recursive: true, force: true })
    })

    //getCode, 取得reject之code, 未reject時為'resolved'
    let getCode = async (...args) => {
        try {
            await ensureBins(...args)
            return 'resolved'
        }
        catch (err) {
            return String(err.code)
        }
    }

    //getRevoked, 取得已撤銷之Proxy
    let getRevoked = () => {
        let r = Proxy.revocable({}, {})
        r.revoke()
        return r.proxy
    }

    it('should treat a missing, undefined or null opt as not given (E1)', async function() {
        assert.strict.equal(await getCode(), 'E_OFFLINE_MISSING')
        assert.strict.equal(await getCode(undefined), 'E_OFFLINE_MISSING')
        assert.strict.equal(await getCode(null), 'E_OFFLINE_MISSING')
    })

    it('should reject with E_ARG when the given opt is not a plain object or cannot be read (E1)', async function() {
        let kpCase = {
            'empty string': '',
            'zero': 0,
            'false': false,
            'array': [],
            'function': () => {},
            'class instance': new Date(),
            'revoked proxy': getRevoked(),
        }
        for (let k of Object.keys(kpCase)) {
            let code = await getCode(kpCase[k])
            assert.ok(code === 'E_ARG', `${k}: expected E_ARG but got ${code}`)
        }
    })

    it('should neither read nor use pkgRoot and floatingManifestUrl given by the caller (E1, E2)', async function() {
        let reads = []
        let opt = {}
        for (let k of ['pkgRoot', 'floatingManifestUrl']) {
            Object.defineProperty(opt, k, {
                enumerable: true,
                get() {
                    reads.push(k)
                    return 'not-a-valid-value'
                },
            })
        }
        assert.strict.equal(await getCode(opt), 'E_OFFLINE_MISSING')
        assert.strict.deepEqual(reads, [])
    })

    it('should read an accessor of opt with the caller object as this (E1)', async function() {
        //offline隨同物件之另一鍵而定; W_BIN_OFFLINE於本案移除, fetch為拒絕連線之替身
        delete process.env.W_BIN_OFFLINE
        try {
            let n = 0
            let opt = {
                noNet: true,
                get offline() {
                    return this === opt && this.noNet
                },
                fetch: async () => {
                    n += 1
                    throw new Error('should not fetch')
                },
            }
            assert.strict.equal(await getCode(opt), 'E_OFFLINE_MISSING')
            assert.strict.equal(n, 0)
        }
        finally {
            process.env.W_BIN_OFFLINE = '1'
        }
    })

})
