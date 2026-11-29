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
                    quality: map.quality !== undefined ? map.quality : provider.quality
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

    // Collapse/expand state. Explicit user state (set via clicking) overrides
    // the defaults: single-game series are expanded, everything else is
    // collapsed, and search auto-expands all matched series and entries.
    const seriesState = new Map(); // seriesName -> 'expanded' | 'collapsed'
    const entryState = new Map(); // 'seriesName|entryName' -> 'expanded' | 'collapsed'

    function isSeriesExpanded(seriesName, entryCount, query) {
        const state = seriesState.get(seriesName);
        if (state !== undefined) return state === 'expanded';
        return entryCount === 1 || query !== '';
    }

    function isEntryExpanded(entryKey, query) {
        const state = entryState.get(entryKey);
        if (state !== undefined) return state === 'expanded';
        return query !== '';
    }

    function toggleSeries(seriesName, entryCount, query) {
        seriesState.set(seriesName, isSeriesExpanded(seriesName, entryCount, query) ? 'collapsed' : 'expanded');
        render(rawData, filterInput.value);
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

                const seriesExpanded = isSeriesExpanded(seriesName, entriesToShow.length, query);
                const title = document.createElement('h2');
                title.className = 'series-title' + (seriesExpanded ? '' : ' collapsed');
                title.setAttribute('aria-expanded', String(seriesExpanded));
                const seriesNameEl = document.createElement('span');
                seriesNameEl.className = 'series-name';
                seriesNameEl.textContent = seriesName;
                title.appendChild(seriesNameEl);
                const seriesCount = document.createElement('span');
                seriesCount.className = 'section-count';
                seriesCount.textContent = entriesToShow.length + (entriesToShow.length === 1 ? ' game' : ' games');
                title.appendChild(seriesCount);
                title.addEventListener('click', () => toggleSeries(seriesName, entriesToShow.length, query));
                section.appendChild(title);

                const seriesBody = document.createElement('div');
                seriesBody.className = 'series-body' + (seriesExpanded ? ' expanded' : '');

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

                    entry.maps.forEach(map => {
                        const card = document.createElement('div');
                        card.className = 'map-card';

                        let leftTagsHtml = '';
                        map.locations?.slice().sort((a, b) => a.localeCompare(b)).forEach(loc => {
                            leftTagsHtml += `<span class="tag tag-location">${loc}</span>`;
                        });
                        map.purposes?.slice().sort((a, b) => a.localeCompare(b)).forEach(purp => {
                            leftTagsHtml += `<span class="tag tag-purpose">${purp}</span>`;
                        });

                        const sourceHtml = map.source_url
                            ? `<a href="${map.source_url}" target="_blank" class="source-link">Source: ${map.source} ↗</a>`
                            : `Source: ${map.source}`;

                        card.innerHTML = `
                            <div class="map-info">
                                ${map.quality ? `<span class="badge quality-${map.quality}">${map.quality}</span>` : ''}
                                ${map.type ? `<span class="badge type-${map.type}">${map.type}</span>` : ''}
                                ${leftTagsHtml}
                                <div class="map-source">${sourceHtml}</div>
                            </div>
                            <a href="${map.url}" target="_blank" class="url-link${map.type === 'open' ? ' url-link-green' : ''}">View Map</a>
                        `;
                        mapsGrid.appendChild(card);
                    });

                    entryBody.appendChild(mapsGrid);
                    entryEl.appendChild(entryBody);
                    seriesBody.appendChild(entryEl);
                });

                section.appendChild(seriesBody);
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
