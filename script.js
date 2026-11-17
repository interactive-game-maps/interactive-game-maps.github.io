document.addEventListener('DOMContentLoaded', () => {
    const contentEl = document.getElementById('content');
    const filterInput = document.getElementById('filterInput');

    // Load and combine data from both external_maps.js and internal_maps.js
    let rawData = [];
    if (typeof external_maps_json !== 'undefined') rawData = rawData.concat(external_maps_json);
    if (typeof internal_maps_json !== 'undefined') rawData = rawData.concat(internal_maps_json);

    const combinedData = [];
    const seriesMap = {};

    rawData.forEach(item => {
        const isSeries = !!item.series;
        const seriesName = isSeries ? item.series : (item.name || '');

        if (!seriesName) return;

        if (!seriesMap[seriesName]) {
            seriesMap[seriesName] = {
                series: seriesName,
                entries: []
            };
            combinedData.push(seriesMap[seriesName]);
        }

        if (isSeries) {
            item.entries.forEach(entry => {
                const existingEntry = seriesMap[seriesName].entries.find(e => e.name === entry.name);
                if (existingEntry) {
                    existingEntry.maps.push(...entry.maps);
                } else {
                    seriesMap[seriesName].entries.push(entry);
                }
            });
        } else {
            const existingEntry = seriesMap[seriesName].entries.find(e => e.name === item.name);
            if (existingEntry) {
                existingEntry.maps.push(...item.maps);
            } else {
                seriesMap[seriesName].entries.push({ name: item.name, maps: item.maps });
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

    // Helper: check if all query terms match anywhere in the searchable text
    function termsMatch(queryTerms, seriesName, entryName, locations, purposes) {
        const searchable = [
            seriesName.toLowerCase(),
            entryName.toLowerCase(),
            ...(locations || []).map(l => l.toLowerCase()),
            ...(purposes || []).map(p => p.toLowerCase()),
        ].join(' ');

        return queryTerms.every(term => searchable.includes(term));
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
            const entries = isSeries ? item.entries : [{ name: item.name, maps: item.maps }];

            // Check if the series itself matches the filter
            const seriesMatches = termsMatch(queryTerms, seriesName, '', [], []);

            // Filter entries and maps
            const filteredEntries = entries.filter(entry => {
                const mapMatches = entry.maps.some(map => {
                    return termsMatch(queryTerms, seriesName, entry.name, map.locations, map.purposes);
                });
                return mapMatches;
            });

            // If we are filtering, show the section if the series matches or there are matching entries
            if (query !== '' && !seriesMatches && filteredEntries.length === 0) {
                return;
            }

            // When the series matches but no entries do, show all entries
            const entriesToShow = (query !== '' && seriesMatches && filteredEntries.length === 0)
                ? entries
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

                    const entryTitle = document.createElement('h3');
                    entryTitle.className = 'entry-title';
                    entryTitle.textContent = entry.name;
                    entryEl.appendChild(entryTitle);

                    const mapsGrid = document.createElement('div');
                    mapsGrid.className = 'maps-grid';

                    entry.maps.forEach(map => {
                        // Only filter maps when neither the series nor the entry matches the query
                        const locs = (map.locations || []).map(l => l.toLowerCase());
                        const purps = (map.purposes || []).map(p => p.toLowerCase());

                        if (query !== '' &&
                            !seriesMatches &&
                            !termsMatch(queryTerms, seriesName, entry.name, map.locations, map.purposes)) {
                            return;
                        }

                        const card = document.createElement('div');
                        card.className = 'map-card';

                        let leftTagsHtml = '';
                        map.locations?.forEach(loc => {
                            leftTagsHtml += `<span class="tag tag-location">${loc}</span>`;
                        });
                        map.purposes?.forEach(purp => {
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

                    entryEl.appendChild(mapsGrid);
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
});
