/*
This file is part of FeatherPanel.

Copyright (C) 2025 MythicalSystems Studios
Copyright (C) 2025 FeatherPanel Contributors
Copyright (C) 2025 Cassian Gherman (aka NaysKutzu)

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as published
by the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

See the LICENSE file or <https://www.gnu.org/licenses/>.
*/

import { cache } from 'react';
import { headers } from 'next/headers';
import { readFile, stat } from 'fs/promises';
import path from 'path';
import type { AppSettings, CoreInfo } from '@/types/settings';
import { getBaseUrl, settingsApi } from '@/lib/settings-api';
import { ICON_LIBRARY_COOKIE_NAME, LOCALE_COOKIE_NAME } from '@/lib/locale-constants';
import type { IconLibrary } from '@/lib/iconLibrary';

export { LOCALE_COOKIE_NAME, ICON_LIBRARY_COOKIE_NAME };

export type ServerBootData = {
    settings: AppSettings | null;
    core: CoreInfo | null;
    locale: string;
    translations: Record<string, unknown>;
    /**
     * True on static public routes (login, status, ...): only the namespaces anonymous
     * chrome needs are inlined into the RSC payload and the client backfills the full
     * catalog after hydration (see TranslationProvider).
     */
    translationsPartial: boolean;
    iconLibrary: IconLibrary;
};

/**
 * Namespaces only reachable behind authentication. The shipped catalog is ~1.4 MB and
 * was serialized into every page payload - including the anonymous login page, where it
 * made up almost all of the >1 MB HTML. Public routes skip these namespaces; the client
 * fetches the full catalog in the background after hydration.
 */
const AUTHENTICATED_ONLY_NAMESPACES = new Set([
    'admin',
    'admin_updates',
    'adminWingsBackups',
    'adminBackupSchedules',
    'adminInactive',
    'adminNodeAlerts',
    'adminSecurity',
    'adminHealth',
    'adminServerBandwidth',
    'adminWebsiteUptime',
    'webSpaces',
    'files',
    'vds',
    'vms',
    'featheros',
    'teams',
    'servers',
    'server',
    'serverConsole',
    'serverAllocations',
    'serverActivities',
    'serverDatabases',
    'serverBackups',
    'serverImport',
    'serverFirewall',
    'serverFastDl',
    'serverProxy',
    'serverSubdomains',
    'serverSchedules',
    'serverTasks',
    'serverSubusers',
    'serverStartup',
    'serverSettings',
    'serverCrashes',
    'serverDevices',
    'serverBandwidth',
    'serverPrivateNetworks',
    'privateNetworks',
    'bandwidth',
    'lifecycleHooks',
    'keptBackups',
    'setup_wizard',
    'onboarding',
    'globalSearch',
    'chatbot',
    'modules',
    'activityLabels',
    'breadcrumbs',
    'shortcuts',
    'impersonation',
    'twoFactorGrace',
    'openSource',
]);

function pickPublicNamespaces(catalog: Record<string, unknown>): Record<string, unknown> {
    const subset: Record<string, unknown> = {};
    for (const key of Object.keys(catalog)) {
        if (!AUTHENTICATED_ONLY_NAMESPACES.has(key)) {
            subset[key] = catalog[key];
        }
    }
    return subset;
}

/** src/proxy.ts marks static public routes so the layout can ship a trimmed catalog. */
async function isPublicRouteRequest(): Promise<boolean> {
    try {
        return (await headers()).get('x-feather-public-route') === '1';
    } catch {
        return false;
    }
}

const DEFAULT_LOCALE = 'en';
const PRIMARY_LOCALE = 'en';

function normalizeLocaleCode(code: string): string {
    return code.trim().toLowerCase().replace(/_/g, '-');
}

function deepMerge(target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> {
    const output = { ...target };
    for (const key in source) {
        if (source[key] && typeof source[key] === 'object' && !Array.isArray(source[key])) {
            output[key] = deepMerge(
                (target[key] as Record<string, unknown>) || {},
                source[key] as Record<string, unknown>,
            );
        } else {
            output[key] = source[key];
        }
    }
    return output;
}

function isPlainCatalog(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Backend `/api/system/translations/{lang}` returns the catalog via sendManualResponse
 * (raw JSON object). Admin APIs may wrap with `{ success, data }`. Empty installs can
 * return `[]`.
 */
function unwrapTranslationCatalog(data: unknown): Record<string, unknown> {
    if (!isPlainCatalog(data)) return {};

    if (data.success === true && isPlainCatalog(data.data)) {
        return data.data;
    }

    // Raw catalog from System\TranslationsController::sendManualResponse
    if (typeof data.success !== 'boolean') {
        return data;
    }

    return {};
}

// Parsed catalogs by path, reused while the file's mtime is unchanged. The shipped en.json is
// over 1 MB: reading and parsing it on every server render was a large share of SSR time.
const catalogFileCache = new Map<string, { mtimeMs: number; catalog: Record<string, unknown> | null }>();

async function readJsonCatalog(filePath: string): Promise<Record<string, unknown> | null> {
    try {
        const { mtimeMs } = await stat(filePath);
        const cached = catalogFileCache.get(filePath);
        if (cached && cached.mtimeMs === mtimeMs) return cached.catalog;

        const raw = await readFile(filePath, 'utf8');
        const parsed: unknown = JSON.parse(raw);
        const catalog = isPlainCatalog(parsed) && Object.keys(parsed).length > 0 ? parsed : null;
        catalogFileCache.set(filePath, { mtimeMs, catalog });
        return catalog;
    } catch {
        return null;
    }
}

/** Shipped Next public catalog (usually only `en.json`). */
async function loadFrontendLocale(lang: string): Promise<Record<string, unknown> | null> {
    return readJsonCatalog(path.join(process.cwd(), 'public', 'locales', `${lang}.json`));
}

/**
 * Installed/custom langs from FeatherCloud / admin upload live in
 * `backend/public/translations/{lang}.json`. Prefer the system API (works in Docker
 * via INTERNAL_API_URL); fall back to sibling filesystem paths for local monorepo.
 */
async function loadBackendTranslations(lang: string): Promise<Record<string, unknown>> {
    const normalized = normalizeLocaleCode(lang) || PRIMARY_LOCALE;

    try {
        const res = await fetch(`${getBaseUrl()}/api/system/translations/${encodeURIComponent(normalized)}`, {
            // Short cache - admins can install new locales from FeatherCloud at any time.
            ...(process.env.NODE_ENV === 'development'
                ? { cache: 'no-store' as const }
                : { next: { revalidate: 30, tags: ['translations', `translations:${normalized}`] } }),
            headers: {
                Accept: 'application/json',
            },
        });
        if (res.ok) {
            const catalog = unwrapTranslationCatalog(await res.json());
            if (Object.keys(catalog).length > 0) return catalog;
        }
    } catch {
        // Fall through to filesystem paths.
    }

    const candidates = [
        process.env.TRANSLATIONS_DIR ? path.join(process.env.TRANSLATIONS_DIR, `${normalized}.json`) : null,
        // Local monorepo: frontendv2/ → ../backend/public/translations
        path.join(process.cwd(), '..', 'backend', 'public', 'translations', `${normalized}.json`),
        path.join(process.cwd(), 'backend', 'public', 'translations', `${normalized}.json`),
    ].filter(Boolean) as string[];

    for (const filePath of candidates) {
        const catalog = await readJsonCatalog(filePath);
        if (catalog) return catalog;
    }

    return {};
}

function resolveLocale(cookieLocale: string | null | undefined, settings: AppSettings | null): string {
    const adminDefault = normalizeLocaleCode(settings?.app_locale_default || '') || DEFAULT_LOCALE;
    const locked = settings?.app_locale_lock === 'true';
    if (locked) return adminDefault;

    const fromCookie = cookieLocale ? normalizeLocaleCode(cookieLocale) : '';
    if (fromCookie) return fromCookie;
    return adminDefault;
}

function resolveIconLibrary(cookieValue: string | null | undefined): IconLibrary {
    const raw = String(cookieValue || '')
        .trim()
        .toLowerCase();
    if (raw === 'tabler' || raw === 'mdi' || raw === 'phosphor' || raw === 'lucide') {
        return raw;
    }
    return 'lucide';
}

/**
 * Mirror client TranslationContext merge order:
 * 1) frontend `/locales/{lang|en}.json` base
 * 2) backend primary (`en`) overlays (custom/admin strings)
 * 3) backend selected locale overlays (installed FeatherCloud / uploaded langs)
 */
export const getServerBootData = cache(
    async (cookieLocale?: string | null, cookieIconLibrary?: string | null): Promise<ServerBootData> => {
        const publicSettings = await settingsApi.getPublicSettings();
        const settings = publicSettings?.settings ?? null;
        const core = publicSettings?.core ?? null;
        const locale = resolveLocale(cookieLocale, settings);
        const iconLibrary = resolveIconLibrary(cookieIconLibrary);

        // Independent sources: load them in parallel instead of one after another.
        const [frontendCatalog, backendPrimary, backendLang] = await Promise.all([
            loadFrontendLocale(locale).then(async (c) => c || (await loadFrontendLocale(PRIMARY_LOCALE))),
            loadBackendTranslations(PRIMARY_LOCALE),
            locale !== PRIMARY_LOCALE ? loadBackendTranslations(locale) : Promise.resolve<Record<string, unknown>>({}),
        ]);

        let translations = frontendCatalog || {};

        // Backend catalogs are the source of truth for downloaded/custom languages.
        if (Object.keys(backendPrimary).length > 0) {
            translations = deepMerge(translations, backendPrimary);
        }
        if (Object.keys(backendLang).length > 0) {
            translations = deepMerge(translations, backendLang);
        }

        const translationsPartial = await isPublicRouteRequest();
        if (translationsPartial) {
            translations = pickPublicNamespaces(translations);
        }

        return {
            settings,
            core,
            locale,
            translations,
            translationsPartial,
            iconLibrary,
        };
    },
);
