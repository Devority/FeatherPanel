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

import type { MetadataRoute } from 'next';
import { settingsApi } from '@/lib/settings-api';

// Panels default to noindex; indexing only opens up when the admin turns on
// app_seo_indexing (same flag generateMetadata uses for the robots meta tag).
export default async function robots(): Promise<MetadataRoute.Robots> {
    let indexingEnabled = false;
    try {
        const publicSettings = await settingsApi.getPublicSettings();
        indexingEnabled = publicSettings?.settings?.app_seo_indexing === 'true';
    } catch {
        indexingEnabled = false;
    }

    if (!indexingEnabled) {
        return {
            rules: [{ userAgent: '*', disallow: '/' }],
        };
    }

    return {
        rules: [
            {
                userAgent: '*',
                allow: '/',
                disallow: [
                    '/api/',
                    '/admin/',
                    '/dashboard/',
                    '/account/',
                    '/preferences/',
                    '/server/',
                    '/vds/',
                    '/webspace/',
                    '/webspaces/',
                    '/os/',
                    '/pma/',
                    '/webmail/',
                    '/mcp/',
                ],
            },
        ],
    };
}
