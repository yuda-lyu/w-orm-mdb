import fs from 'fs'
import path from 'path'
import { badVals, tryCases } from './storeOptCases.mjs'


//本檔供unit-storeopt於子行程使用(會改動fs、環境變數與工作目錄而不還原); 不啟動執行檔, 故與平台無關


//watch, 觀察各實例實際採用之儲存位置: 以createStorage所查之第一個路徑為資料庫檔案, 以init所查之第一個路徑為model檔(各案之夾內沒有model檔, 故必查其是否存在);
//執行檔之快取指向不存在之夾且不得連網, 故createStorage止於取得執行檔, 不建出任何檔案
//回傳{ W, uses }: W(opt)建構一個實例, 其close()執行上述二函數; uses為各次W之[資料庫檔案, model檔], 建構拋錯者為[]
export let watch = (WOrm, dir) => {
    process.env.W_BIN_CACHE = path.join(dir, 'no-such-cache')
    process.env.W_BIN_MIRROR = ''
    process.env.W_BIN_OFFLINE = '1'
    let seen = []
    let lstatSync = fs.lstatSync
    fs.lstatSync = (fp, ...rest) => {
        seen.push(String(fp))
        return lstatSync(fp, ...rest)
    }
    let uses = []
    let firstOf = async (fun) => {
        seen = []
        await fun().catch(() => {})
        return seen[0]
    }
    let W = (...args) => {
        let use = []
        uses.push(use)
        let wo = WOrm(...args)
        return {
            wo,
            close: async () => {
                use.push(await firstOf(wo.createStorage))
                use.push(await firstOf(async () => (await wo.init()).close()))
            },
        }
    }
    return { W, uses }
}


//tryAll, 逐值建構並回傳{ 案名: [結果, 建出之項目, 採用之位置] }: tryCases之全部案, 其組成路徑之鍵為storage與fdModels; 另加此二鍵之無效值, tryCases只對url、db、cl為之
export let tryAll = async ({ W, uses }, dir, loc) => {
    let n0 = uses.length
    let rs = await tryCases(W, dir, loc, ['storage', 'fdModels'])
    for (let key of ['storage', 'fdModels']) {
        for (let [nm, mk] of [...badVals, ['a lone surrogate', () => 'a\uD800']]) {
            let d = path.join(dir, `${key} ${nm}`)
            fs.mkdirSync(d)
            process.chdir(d)
            let r = 'constructed'
            try {
                await W({ ...loc, [key]: mk() }).close()
            }
            catch (err) {
                r = err.constructor === Error ? err.message : `not an Error: ${String(err)}`
            }
            rs[`opt.${key} is ${nm}`] = [r, fs.readdirSync(d)]
        }
    }
    process.chdir(dir)
    return Object.fromEntries(Object.entries(rs).map(([k, v], i) => [k, [...v, uses[n0 + i]]]))
}
