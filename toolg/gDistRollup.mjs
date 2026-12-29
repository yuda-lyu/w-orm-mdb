import rollupFiles from 'w-package-tools/src/rollupFiles.mjs'
import getFiles from 'w-package-tools/src/getFiles.mjs'


let fdSrc = './src'
let fdTar = './dist'


rollupFiles({
    fns: 'WOrmMdb.mjs',
    fdSrc,
    fdTar,
    nameDistType: 'kebabCase',
    globals: {
        'util': 'util',
        'events': 'events',
        'fs': 'fs',
        'path': 'path',
        'module': 'module', //w-orm-reladb之requireModel.js以createRequire載入js格式之model檔
        'sequelize': 'sequelize',
        'mssql': 'mssql',
        'sqlite': 'sqlite',
        'async': 'async',
        'eslint': 'eslint', //w-auto-sequelize的auto-sequelize.js有使用eslint, 故得設定eslint為不打包名單
    },
    external: [
        'util',
        'events',
        'fs',
        'path',
        'module',
        'sequelize',
        'mssql',
        'sqlite',
        'async',
        'eslint',
    ],
})

