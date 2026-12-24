import type { Plugin } from 'vite';
export declare const VENDOR_SURFACE: string;
export declare function vendorSurface(names: Map<string, Iterable<string>>): string;
export declare function wmVendorSurface(opts: { entry: string; skip: RegExp; lazy: RegExp }): Plugin;
