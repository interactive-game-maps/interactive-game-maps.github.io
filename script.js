document.addEventListener('DOMContentLoaded', () => {
    const contentEl = document.getElementById('content');
    const filterInput = document.getElementById('filterInput');

    // Load and combine data from both external_maps.js and internal_maps.js
    let rawData = [];
    if (typeof external_maps_json !== 'undefined') rawData = rawData.concat(external_maps_json);
    if (typeof internal_maps_json !== 'undefined') rawData = rawData.concat(internal_maps_json);

    // Flatten providers[].maps into a single maps array per entry.
    // Resolves source, source_url, type, and quality from provider with per-map overrides.
    function flattenProviderMaps(entry) {
        if (entry.maps && !entry.providers) {
            // Already flat (e.g. from a previous merge)
            return entry.maps;
        }
        const allMaps = [];
        (entry.providers || []).forEach(provider => {
            (provider.maps || []).forEach(map => {
                allMaps.push({
                    ...map,
                    source: map.source || provider.source || '',
                    source_url: map.source_url !== undefined ? map.source_url : provider.source_url,
                    type: map.type !== undefined ? map.type : provider.type,
                    quality: map.quality !== undefined ? map.quality : provider.quality,
                    landing_url: provider.url
                });
            });
        });
        return allMaps;
    }

    const combinedData = [];
    const seriesMap = {};

    rawData.forEach(item => {
        const isSeries = !!item.series;
        const seriesName = isSeries ? item.series : (item.name || '');

        if (!seriesName) return;

        if (!seriesMap[seriesName]) {
            seriesMap[seriesName] = {
                series: seriesName,
                aliases: item.aliases || [],
                entries: []
            };
            combinedData.push(seriesMap[seriesName]);
        } else if (item.aliases) {
            // Merge aliases from additional sources
            item.aliases.forEach(a => {
                if (!seriesMap[seriesName].aliases.includes(a)) {
                    seriesMap[seriesName].aliases.push(a);
                }
            });
        }

        if (isSeries) {
            item.entries.forEach(entry => {
                const existingEntry = seriesMap[seriesName].entries.find(e => e.name === entry.name);
                const newMaps = flattenProviderMaps(entry);
                if (existingEntry) {
                    existingEntry.maps.push(...newMaps);
                    // Merge entry aliases
                    if (entry.aliases) {
                        entry.aliases.forEach(a => {
                            if (!existingEntry.aliases || !existingEntry.aliases.includes(a)) {
                                if (!existingEntry.aliases) existingEntry.aliases = [];
                                existingEntry.aliases.push(a);
                            }
                        });
                    }
                } else {
                    seriesMap[seriesName].entries.push({
                        name: entry.name,
                        aliases: entry.aliases || [],
                        maps: newMaps
                    });
                }
            });
        } else {
            const newMaps = flattenProviderMaps(item);
            const existingEntry = seriesMap[seriesName].entries.find(e => e.name === item.name);
            if (existingEntry) {
                existingEntry.maps.push(...newMaps);
            } else {
                seriesMap[seriesName].entries.push({
                    name: item.name,
                    aliases: item.aliases || [],
                    maps: newMaps
                });
            }
        }
    });

    rawData = combinedData;

    // Sort helper: source type order (open=1, closed=2, commercial=3)
    const typeOrder = { open: 1, closed: 2, commercial: 3 };

    // Sort: series → entry → quality (high before low) → source type
    rawData.forEach(series => {
        series.entries.sort((a, b) => a.name.localeCompare(b.name));
        series.entries.forEach(entry => {
            entry.maps.sort((a, b) => {
                const lowA = a.quality === 'low' ? 1 : 0;
                const lowB = b.quality === 'low' ? 1 : 0;
                if (lowA !== lowB) return lowA - lowB;
                const typeA = typeOrder[a.type] ?? 99;
                const typeB = typeOrder[b.type] ?? 99;
                return typeA - typeB;
            });
        });
    });
    rawData.sort((a, b) => a.series.localeCompare(b.series));

    function normalize(text) {
        return text.toLowerCase().replace(/[^a-z0-9]/g, "");
    }

    function termsMatch(queryTerms, seriesName, seriesAliases, entryName, entryAliases, locations, purposes) {
        const seriesNames = [seriesName, ...(seriesAliases || [])];
        const entryNames = [entryName, ...(entryAliases || [])];

        const searchable = [
            ...seriesNames,
            ...entryNames,
            ...(locations || []),
            ...(purposes || []),
            // Include joined series + entry forms, e.g. "GTA3"
            ...seriesNames.flatMap(series =>
                entryNames.map(entry => `${series}${entry}`)
            ),
        ].map(normalize).join(" ");

        return queryTerms.every(term => searchable.includes(normalize(term)));
    }

    // Active filter state
    const activeFilters = {
        quality: new Set(['high']),
        type: new Set(['open', 'closed', 'commercial'])
    };

    // Helper: check if a map passes the active filters
    function passesFilters(map) {
        if (map.quality && !activeFilters.quality.has(map.quality)) {
            return false;
        }
        if (map.type && !activeFilters.type.has(map.type)) {
            return false;
        }
        return true;
    }

    // Most frequent value in a list (first one wins on ties)
    function mostCommon(values) {
        const counts = new Map();
        values.forEach(value => counts.set(value, (counts.get(value) || 0) + 1));
        let best, bestCount = -1;
        counts.forEach((count, value) => {
            if (count > bestCount) {
                best = value;
                bestCount = count;
            }
        });
        return best;
    }

    // Group maps so that all maps of a provider with a landing page are
    // rendered as a single card (with a dropdown to the individual maps).
    // Maps without a landing page each stay their own card.
    function groupMapsByProvider(maps) {
        const groups = [];
        const groupIndex = new Map();
        maps.forEach(map => {
            if (!map.landing_url) {
                groups.push({
                    source: map.source,
                    source_url: map.source_url,
                    landing_url: undefined,
                    maps: [map]
                });
                return;
            }
            const key = map.source + '|' + map.landing_url;
            if (!groupIndex.has(key)) {
                groupIndex.set(key, groups.length);
                groups.push({
                    source: map.source,
                    source_url: map.source_url,
                    landing_url: map.landing_url,
                    maps: [map]
                });
            } else {
                groups[groupIndex.get(key)].maps.push(map);
            }
        });
        groups.forEach(group => {
            if (!group.source_url) {
                group.source_url = group.maps.find(map => map.source_url)?.source_url;
            }
            group.type = mostCommon(group.maps.map(map => map.type));
        });
        return groups;
    }

    // Close all open map dropdowns
    function closeAllDropdowns() {
        document.querySelectorAll('.map-dropdown.open').forEach(dropdown => {
            dropdown.classList.remove('open');
            const toggle = dropdown.parentElement.querySelector('.map-dropdown-toggle');
            if (toggle) toggle.setAttribute('aria-expanded', 'false');
        });
    }

    // Collapse/expand state for game entries. Explicit user state (set via
    // clicking) overrides the default: entries are collapsed, and search
    // auto-expands all matched entries.
    const entryState = new Map(); // 'seriesName|entryName' -> 'expanded' | 'collapsed'

    function isEntryExpanded(entryKey, query) {
        const state = entryState.get(entryKey);
        if (state !== undefined) return state === 'expanded';
        return query !== '';
    }

    function toggleEntry(entryKey, query) {
        entryState.set(entryKey, isEntryExpanded(entryKey, query) ? 'collapsed' : 'expanded');
        render(rawData, filterInput.value);
    }

    function render(data, filterText = '') {
        contentEl.innerHTML = '';
        const query = filterText.toLowerCase().trim();

        if (data.length === 0 && query === '') {
            contentEl.innerHTML = '<div class="no-results">No data available.</div>';
            return;
        }

        // Split query into individual terms for multi-word search
        const queryTerms = query.split(/\s+/).filter(t => t.length > 0);

        let hasResults = false;

        data.forEach(item => {
            // Check if this is a series-based object or a single-entry object
            const isSeries = !!item.series;
            const seriesName = isSeries ? item.series : (item.name || '');
            const entries = isSeries ? item.entries : [{ name: item.name, aliases: item.aliases || [], maps: item.maps }];

            // Check if the series itself matches the filter
            const seriesMatches = termsMatch(queryTerms, seriesName, item.aliases, '', [], [], []);

            // Filter entries and maps by both search query AND active filters
            const filteredEntries = [];
            entries.forEach(entry => {
                const filteredMaps = entry.maps.filter(map => {
                    // First check quality/type filters
                    if (!passesFilters(map)) return false;
                    // Then check search query
                    return termsMatch(queryTerms, seriesName, item.aliases, entry.name, entry.aliases, map.locations, map.purposes);
                });

                if (filteredMaps.length > 0) {
                    // Create a copy with only the filtered maps
                    filteredEntries.push({ ...entry, maps: filteredMaps });
                }
            });

            // If we are filtering, show the section if the series matches or there are matching entries
            if (query !== '' && !seriesMatches && filteredEntries.length === 0) {
                return;
            }

            // When the series matches but no entries do, show all entries (but still filtered by quality/type)
            const entriesToShow = (query !== '' && seriesMatches && filteredEntries.length === 0)
                ? entries.filter(entry => entry.maps.some(map => passesFilters(map)))
                : filteredEntries;

            if (entriesToShow.length > 0) {
                hasResults = true;
                const section = document.createElement('section');
                section.className = 'series-section';

                const title = document.createElement('h2');
                title.className = 'series-title';
                title.textContent = seriesName;
                section.appendChild(title);

                entriesToShow.forEach(entry => {
                    const entryEl = document.createElement('div');
                    entryEl.className = 'entry-section';

                    const entryKey = seriesName + '|' + entry.name;
                    const entryExpanded = isEntryExpanded(entryKey, query);
                    const entryTitle = document.createElement('h3');
                    entryTitle.className = 'entry-title' + (entryExpanded ? '' : ' collapsed');
                    entryTitle.setAttribute('aria-expanded', String(entryExpanded));
                    const entryNameEl = document.createElement('span');
                    entryNameEl.className = 'entry-name';
                    entryNameEl.textContent = entry.name;
                    entryTitle.appendChild(entryNameEl);
                    const entryCount = document.createElement('span');
                    entryCount.className = 'section-count';
                    entryCount.textContent = entry.maps.length + (entry.maps.length === 1 ? ' map' : ' maps');
                    entryTitle.appendChild(entryCount);
                    entryTitle.addEventListener('click', () => toggleEntry(entryKey, query));
                    entryEl.appendChild(entryTitle);

                    const entryBody = document.createElement('div');
                    entryBody.className = 'entry-body' + (entryExpanded ? ' expanded' : '');

                    const mapsGrid = document.createElement('div');
                    mapsGrid.className = 'maps-grid';

                    const groups = groupMapsByProvider(entry.maps);

                    groups.forEach(group => {
                        const card = document.createElement('div');
                        card.className = 'map-card';

                        // Aggregate locations and purposes across all maps of this provider
                        const locations = [...new Set(group.maps.flatMap(map => map.locations || []))];
                        const purposes = [...new Set(group.maps.flatMap(map => map.purposes || []))];

                        let leftTagsHtml = '';
                        locations.sort((a, b) => a.localeCompare(b)).forEach(loc => {
                            leftTagsHtml += `<span class="tag tag-location">${loc}</span>`;
                        });
                        purposes.sort((a, b) => a.localeCompare(b)).forEach(purp => {
                            leftTagsHtml += `<span class="tag tag-purpose">${purp}</span>`;
                        });

                        const sourceHtml = group.source_url
                            ? `<a href="${group.source_url}" target="_blank" class="source-link">Source: ${group.source} ↗</a>`
                            : `Source: ${group.source}`;

                        const badges = [...new Set(group.maps.map(map => map.quality))].filter(Boolean)
                            .map(quality => `<span class="badge quality-${quality}">${quality}</span>`)
                            .concat(
                                [...new Set(group.maps.map(map => map.type))].filter(Boolean)
                                    .map(type => `<span class="badge type-${type}">${type}</span>`)
                            )
                            .join('');

                        const urlLinkClass = `url-link${group.type === 'open' ? ' url-link-green' : ''}`;
                        const dropdownToggleClass = `map-dropdown-toggle${group.type === 'open' ? ' map-dropdown-toggle-green' : ''}`;

                        if (group.landing_url) {
                            const dropdownItems = group.maps.map(map => {
                                const label = map.locations && map.locations.length
                                    ? map.locations.join(', ')
                                    : 'Main';
                                const metaBadges = [
                                    map.quality ? `<span class="badge quality-${map.quality}">${map.quality}</span>` : '',
                                    map.type ? `<span class="badge type-${map.type}">${map.type}</span>` : '',
                                ].join('');
                                const metaTags = (map.purposes || []).slice().sort((a, b) => a.localeCompare(b))
                                    .map(purp => `<span class="tag tag-purpose">${purp}</span>`).join('');
                                const meta = metaBadges + metaTags;
                                return `
                                    <a href="${map.url}" target="_blank" class="dropdown-item">
                                        <span class="dropdown-item-label">${label} ↗</span>
                                        ${meta ? `<span class="dropdown-item-meta">${meta}</span>` : ''}
                                    </a>`;
                            }).join('');

                            card.innerHTML = `
                                <div class="map-info">
                                    ${badges}
                                    ${leftTagsHtml}
                                    <div class="map-source">${sourceHtml}</div>
                                </div>
                                <div class="map-actions has-dropdown">
                                    <a href="${group.landing_url}" target="_blank" class="${urlLinkClass}">View Map</a>
                                    <button type="button" class="${dropdownToggleClass}" aria-haspopup="true" aria-expanded="false" aria-label="Show individual maps">
                                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                                            <polyline points="6 9 12 15 18 9"></polyline>
                                        </svg>
                                    </button>
                                    <div class="map-dropdown">
                                        ${dropdownItems}
                                    </div>
                                </div>
                            `;

                            const dropdown = card.querySelector('.map-dropdown');
                            const toggle = card.querySelector('.map-dropdown-toggle');
                            toggle.addEventListener('click', (e) => {
                                e.stopPropagation();
                                const isOpen = dropdown.classList.contains('open');
                                closeAllDropdowns();
                                if (!isOpen) {
                                    dropdown.classList.add('open');
                                    toggle.setAttribute('aria-expanded', 'true');
                                }
                            });
                        } else {
                            card.innerHTML = `
                                <div class="map-info">
                                    ${badges}
                                    ${leftTagsHtml}
                                    <div class="map-source">${sourceHtml}</div>
                                </div>
                                <div class="map-actions">
                                    <a href="${group.maps[0].url}" target="_blank" class="${urlLinkClass}">View Map</a>
                                </div>
                            `;
                        }
                        mapsGrid.appendChild(card);
                    });

                    entryBody.appendChild(mapsGrid);
                    entryEl.appendChild(entryBody);
                    section.appendChild(entryEl);
                });

                contentEl.appendChild(section);
            }
        });

        if (!hasResults) {
            contentEl.innerHTML = '<div class="no-results">No maps found matching your search.</div>';
        }
    }

    // Initial render
    render(rawData);

    // Filter event listener
    filterInput.addEventListener('input', (e) => {
        render(rawData, e.target.value);
    });

    // Ctrl+F / Cmd+F focuses the search bar
    document.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
            e.preventDefault();
            filterInput.focus();
            filterInput.select();
        }
    });

    // ---- Filter Button & Menu Logic ----
    const filterToggle = document.getElementById('filter-toggle');
    const filterMenu = document.getElementById('filter-menu');
    const filterReset = document.getElementById('filter-reset');

    // Checkbox elements
    const qualityCheckboxes = {
        high: document.getElementById('filter-quality-high'),
        low: document.getElementById('filter-quality-low')
    };
    const typeCheckboxes = {
        open: document.getElementById('filter-type-open'),
        closed: document.getElementById('filter-type-closed'),
        commercial: document.getElementById('filter-type-commercial')
    };

    // Toggle filter menu
    if (filterToggle && filterMenu) {
        filterToggle.addEventListener('click', (e) => {
            e.stopPropagation();
            filterMenu.classList.toggle('open');
            filterToggle.classList.toggle('active');
        });

        // Close menu when clicking outside
        document.addEventListener('click', (e) => {
            const container = document.getElementById('filter-container');
            if (container && !container.contains(e.target)) {
                filterMenu.classList.remove('open');
                filterToggle.classList.remove('active');
            }
        });
    }

    // Close map dropdowns when clicking outside of them
    document.addEventListener('click', (e) => {
        if (!e.target.closest('.map-dropdown')) {
            closeAllDropdowns();
        }
    });

    // Update active filters from checkboxes
    function syncFilters() {
        activeFilters.quality.clear();
        Object.entries(qualityCheckboxes).forEach(([key, input]) => {
            if (input.checked) activeFilters.quality.add(key);
        });

        activeFilters.type.clear();
        Object.entries(typeCheckboxes).forEach(([key, input]) => {
            if (input.checked) activeFilters.type.add(key);
        });

        // Re-render with current filters and search
        render(rawData, filterInput.value);
    }

    // Attach change listeners to all checkboxes
    Object.values(qualityCheckboxes).forEach(cb => cb.addEventListener('change', syncFilters));
    Object.values(typeCheckboxes).forEach(cb => cb.addEventListener('change', syncFilters));

    // Reset all filters
    if (filterReset) {
        filterReset.addEventListener('click', () => {
            qualityCheckboxes.high.checked = true;
            qualityCheckboxes.low.checked = false;
            Object.values(typeCheckboxes).forEach(cb => cb.checked = true);
            activeFilters.quality.clear();
            activeFilters.quality.add('high');
            activeFilters.type.clear();
            activeFilters.type.add('open');
            activeFilters.type.add('closed');
            activeFilters.type.add('commercial');
            render(rawData, filterInput.value);
        });
    }
});
