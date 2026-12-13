/// <reference types="vite/client" />

/** 构建时由 vite.config.ts 的 define 编入（只这一项，其余 WM_ 变量不进前端） */
interface ImportMetaEnv { readonly WM_DATA_CENTER_URL?: string }
