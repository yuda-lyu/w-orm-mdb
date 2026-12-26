import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import assert from 'assert'
import { spawnSync } from 'child_process'
import { fileURLToPath, pathToFileURL } from 'url'
import { getSrcDir } from './srcDir.mjs'


//建立以假執行檔(fakeConnMDB.cs)取代connMDB.exe之暫存套件根, 供確定性重現執行檔之各種結果(開啟失敗、輸出檔異常、逾時等), 不需真實之Jet
//src/為受測src(見srcDir.mjs)之逐位元組複本, 清單與快取指向假執行檔, 故受測程式走完整之ensureBins → execProcess → 讀取結果路徑, 不改任何受測原始碼
//註: fd須在本套件資料夾之內(node_modules由上層取得), 由呼叫端於測試後刪除


let fdTools = path.dirname(fileURLToPath(import.meta.url))


/**
 * 建立套件根
 *
 * @param {String} fd 輸入暫存資料夾路徑，先清空再建立
 * @returns {Object} 回傳{fdRoot,importFake,play}
 */
function setupFakeRoot(fd) {
    fd = path.resolve(fd)
    let fdRoot = path.join(fd, 'root')
    let fdScripts = path.join(fd, 'scripts')

    //先清殘留再建
    fs.rmSync(fd, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    fs.mkdirSync(path.join(fdRoot, 'src'), { recursive: true })
    fs.mkdirSync(path.join(fdRoot, 'bin'), { recursive: true })
    fs.mkdirSync(fdScripts, { recursive: true })

    //編譯假執行檔(Windows內建csc, 與connMDB.exe之建置方式相同)
    let csc = path.join(process.env.windir || 'C:\\Windows', 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe')
    let fpExe = path.join(fdRoot, 'bin/connMDB.exe')
    let rc = spawnSync(csc, ['-nologo', '-optimize+', `-out:${fpExe}`, path.join(fdTools, 'fakeConnMDB.cs')], { encoding: 'utf8', windowsHide: true })
    assert.strict.strictEqual(rc.status, 0, `csc編譯假執行檔失敗: ${rc.stdout}${rc.stderr}`)

    //清單與快取(離線; W_BIN_OFFLINE由binEnv設定)
    let buf = fs.readFileSync(fpExe)
    let sha = crypto.createHash('sha256').update(buf).digest('hex')
    fs.writeFileSync(path.join(fdRoot, 'bin/manifest.json'), JSON.stringify({
        schema: 1,
        pkg: 'w-orm-mdb',
        mode: 'pinned',
        repo: 'yuda-lyu/w-orm-mdb',
        commit: 'a'.repeat(40),
        files: [{ name: 'connMDB.exe', path: 'bin/connMDB.exe', sha256: sha, size: buf.length }],
    }), 'utf8')
    let fdCache = path.join(fdRoot, 'bin-cache', sha)
    fs.mkdirSync(fdCache, { recursive: true })
    fs.copyFileSync(fpExe, path.join(fdCache, 'connMDB.exe'))

    //受測原始碼之逐位元組複本
    for (let f of fs.readdirSync(getSrcDir())) {
        fs.copyFileSync(path.join(getSrcDir(), f), path.join(fdRoot, 'src', f))
    }

    //importFake
    let importFake = (name) => {
        return import(pathToFileURL(path.join(fdRoot, 'src', name)).href)
    }

    //play, 依序回放lines(第k次呼叫執行檔得第k行, 超過者重複最後一行)並執行fn
    //acts為動作檔內容陣列(第k次呼叫執行第k個, null為無; 指令見fakeConnMDB.cs), 回傳{res,err,n(執行檔被呼叫次數),inputs(每次收到之輸入),times,pid(最後一次之行程識別碼)}
    let seq = 0
    let play = async (lines, fn, acts = []) => {
        let fp = path.join(fdScripts, `s${++seq}.txt`)
        fs.writeFileSync(fp, lines.map((o) => JSON.stringify(o)).join('\n') + '\n', 'utf8')
        acts.forEach((a, k) => {
            if (a !== null) {
                fs.writeFileSync(`${fp}.act${k + 1}`, a.join('\n') + '\n', 'utf8')
            }
        })
        process.env.FAKE_MDB_SCRIPT = fp
        let res = null
        let err = null
        try {
            res = await fn()
        }
        catch (e) {
            err = e
        }
        delete process.env.FAKE_MDB_SCRIPT
        let read = (ext) => {
            try {
                return fs.readFileSync(`${fp}${ext}`, 'utf8')
            }
            catch (e) {
                return ''
            }
        }
        let ls = (ext) => {
            return read(ext).split('\n').filter((s) => s !== '')
        }
        return {
            res,
            err,
            n: Number(read('.n')),
            inputs: ls('.log').map((s) => JSON.parse(s)),
            times: ls('.t').map((s) => s.split(' ').map(Number)),
            pid: Number(read('.pid')),
        }
    }

    return { fdRoot, importFake, play }
}


//b64, 動作檔之內容參數
function b64(s) {
    return Buffer.from(s, 'utf8').toString('base64')
}


export { setupFakeRoot, b64 }
