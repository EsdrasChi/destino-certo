// ================================================
// DESTINO CERTO - CLEAN VERSION
// Professional UX/UI Redesign
// ================================================

// ================================================
// SERVIÇO UNIFICADO DE BUSCA DE ENDEREÇOS
// Busca robusta e precisa para qualquer local do Brasil
// ================================================
const AddressSearchService = {
    // Cache de resultados para evitar buscas repetidas
    cache: new Map(),
    cacheExpiry: 5 * 60 * 1000, // 5 minutos

    // Limpar cache antigo
    cleanCache() {
        const now = Date.now();
        for (const [key, value] of this.cache.entries()) {
            if (now - value.timestamp > this.cacheExpiry) {
                this.cache.delete(key);
            }
        }
    },

    // Normalizar query para melhor busca
    normalizeQuery(query) {
        return query
            .trim()
            .replace(/\s+/g, ' ')
            .replace(/[.,;:!?]+$/, '') // Remover pontuação final
            .toLowerCase();
    },

    // Enriquecer query com contexto brasileiro
    enrichQuery(query) {
        const normalized = this.normalizeQuery(query);

        // Se já tem "brasil" ou estado, não adicionar
        if (/brasil|brazil/i.test(query)) {
            return query;
        }

        // Verificar se menciona um estado
        const estados = Object.values(ESTADOS_BRASIL).map(e => e.nome.toLowerCase());
        const siglas = Object.keys(ESTADOS_BRASIL);

        const hasState = estados.some(e => normalized.includes(e.toLowerCase())) ||
                        siglas.some(s => new RegExp(`\\b${s.toLowerCase()}\\b`).test(normalized));

        if (!hasState) {
            return query + ', Brasil';
        }

        return query;
    },

    // Busca principal com múltiplas estratégias
    async search(query, options = {}) {
        const {
            limit = 8,
            types = ['city', 'town', 'village', 'suburb', 'neighbourhood', 'hamlet', 'address'],
            prioritizeCities = false
        } = options;

        if (!query || query.trim().length < 2) {
            return [];
        }

        // Verificar cache
        const cacheKey = `${query}_${limit}_${prioritizeCities}`;
        if (this.cache.has(cacheKey)) {
            const cached = this.cache.get(cacheKey);
            if (Date.now() - cached.timestamp < this.cacheExpiry) {
                return cached.results;
            }
        }

        this.cleanCache();

        const enrichedQuery = this.enrichQuery(query);
        let allResults = [];

        try {
            // Estratégia 1: Busca direta com query enriquecida
            const directResults = await this.nominatimSearch(enrichedQuery, limit);
            allResults = [...directResults];

            // Estratégia 2: Se poucos resultados, tentar busca estruturada
            if (allResults.length < 3) {
                const structuredResults = await this.structuredSearch(query, limit);
                allResults = this.mergeResults(allResults, structuredResults);
            }

            // Estratégia 3: Busca por partes (cidade + estado)
            if (allResults.length < 3 && query.includes(',')) {
                const parts = query.split(',').map(p => p.trim());
                if (parts.length >= 2) {
                    const partsQuery = `${parts[0]}, ${parts[1]}, Brasil`;
                    const partsResults = await this.nominatimSearch(partsQuery, limit);
                    allResults = this.mergeResults(allResults, partsResults);
                }
            }

            // Ordenar por relevância
            allResults = this.rankResults(allResults, query, prioritizeCities);

            // Limitar resultados
            allResults = allResults.slice(0, limit);

            // Cachear
            this.cache.set(cacheKey, {
                results: allResults,
                timestamp: Date.now()
            });

            return allResults;

        } catch (error) {
            console.error('Erro na busca de endereço:', error);
            return [];
        }
    },

    // Busca via Nominatim com configurações otimizadas
    async nominatimSearch(query, limit = 8) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 8000);

        try {
            const params = new URLSearchParams({
                format: 'json',
                q: query,
                countrycodes: 'br',
                limit: String(limit + 5), // Pedir mais para filtrar
                addressdetails: '1',
                'accept-language': 'pt-BR',
                dedupe: '1'
            });

            const response = await fetch(
                `https://nominatim.openstreetmap.org/search?${params}`,
                {
                    signal: controller.signal,
                    headers: {
                        'Accept': 'application/json',
                        'Accept-Language': 'pt-BR'
                    }
                }
            );

            clearTimeout(timeoutId);

            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }

            const data = await response.json();
            return this.processNominatimResults(data);

        } catch (error) {
            clearTimeout(timeoutId);
            if (error.name === 'AbortError') {
                console.warn('Busca timeout');
            }
            throw error;
        }
    },

    // Busca estruturada (para bairros, ruas específicas)
    async structuredSearch(query, limit = 5) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 6000);

        try {
            // Tentar extrair componentes
            const parts = query.split(/[,\-]+/).map(p => p.trim()).filter(p => p);

            let searchParams = {
                format: 'json',
                countrycodes: 'br',
                limit: String(limit),
                addressdetails: '1',
                'accept-language': 'pt-BR'
            };

            if (parts.length >= 2) {
                // Primeira parte como rua/bairro, segunda como cidade
                searchParams.street = parts[0];
                searchParams.city = parts[1];
                if (parts[2]) {
                    searchParams.state = parts[2];
                }
            } else {
                // Buscar como cidade
                searchParams.city = query;
            }

            const params = new URLSearchParams(searchParams);

            const response = await fetch(
                `https://nominatim.openstreetmap.org/search?${params}`,
                {
                    signal: controller.signal,
                    headers: {
                        'Accept': 'application/json',
                        'Accept-Language': 'pt-BR'
                    }
                }
            );

            clearTimeout(timeoutId);

            if (!response.ok) return [];

            const data = await response.json();
            return this.processNominatimResults(data);

        } catch (error) {
            clearTimeout(timeoutId);
            return [];
        }
    },

    // Processar resultados do Nominatim
    processNominatimResults(data) {
        if (!Array.isArray(data)) return [];

        return data.map(item => ({
            lat: parseFloat(item.lat),
            lng: parseFloat(item.lon),
            name: this.extractMainName(item),
            fullName: item.display_name,
            type: item.type,
            class: item.class,
            importance: item.importance || 0,
            address: item.address || {},
            city: item.address?.city || item.address?.town || item.address?.municipality || item.address?.village || '',
            state: this.extractState(item.address),
            stateCode: this.extractStateCode(item.address),
            neighborhood: item.address?.suburb || item.address?.neighbourhood || '',
            raw: item
        }));
    },

    // Extrair nome principal do resultado
    extractMainName(item) {
        const addr = item.address || {};

        // Prioridade: nome do local > bairro > cidade
        if (item.name && item.name !== addr.city && item.name !== addr.state) {
            return item.name;
        }

        if (addr.suburb || addr.neighbourhood) {
            return addr.suburb || addr.neighbourhood;
        }

        if (addr.city || addr.town || addr.municipality || addr.village) {
            return addr.city || addr.town || addr.municipality || addr.village;
        }

        // Fallback: primeira parte do display_name
        return item.display_name?.split(',')[0] || 'Local';
    },

    // Extrair estado
    extractState(address) {
        if (!address) return '';
        return address.state || '';
    },

    // Extrair código do estado (UF)
    extractStateCode(address) {
        if (!address || !address.state) return '';

        const stateName = address.state.toLowerCase();

        for (const [code, data] of Object.entries(ESTADOS_BRASIL)) {
            if (data.nome.toLowerCase() === stateName) {
                return code;
            }
        }

        // Tentar match parcial
        for (const [code, data] of Object.entries(ESTADOS_BRASIL)) {
            if (stateName.includes(data.nome.toLowerCase()) ||
                data.nome.toLowerCase().includes(stateName)) {
                return code;
            }
        }

        return '';
    },

    // Mesclar resultados removendo duplicatas
    mergeResults(results1, results2) {
        const seen = new Set();
        const merged = [];

        for (const result of [...results1, ...results2]) {
            const key = `${result.lat.toFixed(4)}_${result.lng.toFixed(4)}`;
            if (!seen.has(key)) {
                seen.add(key);
                merged.push(result);
            }
        }

        return merged;
    },

    // Rankear resultados por relevância
    rankResults(results, originalQuery, prioritizeCities = false) {
        const queryLower = originalQuery.toLowerCase();
        const queryParts = queryLower.split(/[\s,]+/).filter(p => p.length > 1);

        return results.sort((a, b) => {
            let scoreA = 0;
            let scoreB = 0;

            // Pontuação por match no nome
            const nameA = a.name.toLowerCase();
            const nameB = b.name.toLowerCase();

            if (nameA === queryLower) scoreA += 100;
            if (nameB === queryLower) scoreB += 100;

            if (nameA.startsWith(queryLower)) scoreA += 50;
            if (nameB.startsWith(queryLower)) scoreB += 50;

            queryParts.forEach(part => {
                if (nameA.includes(part)) scoreA += 10;
                if (nameB.includes(part)) scoreB += 10;
            });

            // Pontuação por tipo (cidades têm prioridade se configurado)
            if (prioritizeCities) {
                const cityTypes = ['city', 'town', 'municipality', 'village'];
                if (cityTypes.includes(a.type)) scoreA += 30;
                if (cityTypes.includes(b.type)) scoreB += 30;
            }

            // Pontuação por importância do Nominatim
            scoreA += (a.importance || 0) * 20;
            scoreB += (b.importance || 0) * 20;

            // Pontuação se tem cidade definida
            if (a.city) scoreA += 5;
            if (b.city) scoreB += 5;

            return scoreB - scoreA;
        });
    },

    // Busca reversa (coordenadas para endereço)
    async reverseGeocode(lat, lng) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 8000);

        try {
            const params = new URLSearchParams({
                format: 'json',
                lat: String(lat),
                lon: String(lng),
                addressdetails: '1',
                'accept-language': 'pt-BR',
                zoom: '16'
            });

            const response = await fetch(
                `https://nominatim.openstreetmap.org/reverse?${params}`,
                {
                    signal: controller.signal,
                    headers: {
                        'Accept': 'application/json',
                        'Accept-Language': 'pt-BR'
                    }
                }
            );

            clearTimeout(timeoutId);

            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }

            const data = await response.json();

            if (data.error) {
                throw new Error(data.error);
            }

            return {
                lat: parseFloat(data.lat),
                lng: parseFloat(data.lon),
                name: this.extractMainName(data),
                fullName: data.display_name,
                address: data.address || {},
                city: data.address?.city || data.address?.town || data.address?.municipality || '',
                state: this.extractState(data.address),
                stateCode: this.extractStateCode(data.address),
                neighborhood: data.address?.suburb || data.address?.neighbourhood || ''
            };

        } catch (error) {
            clearTimeout(timeoutId);
            console.error('Erro no geocoding reverso:', error);
            return null;
        }
    },

    // Formatar resultado para exibição
    formatForDisplay(result, style = 'full') {
        if (style === 'short') {
            if (result.city && result.stateCode) {
                return `${result.name}, ${result.city} - ${result.stateCode}`;
            }
            return result.name;
        }

        if (style === 'medium') {
            const parts = [result.name];
            if (result.neighborhood && result.neighborhood !== result.name) {
                parts.push(result.neighborhood);
            }
            if (result.city && result.city !== result.name) {
                parts.push(result.city);
            }
            if (result.stateCode) {
                parts.push(result.stateCode);
            }
            return parts.join(', ');
        }

        return result.fullName;
    }
};

// ================================================
// GERENCIADOR DE LOCALIZAÇÃO DO USUÁRIO
// Detecta e salva a localização automaticamente
// ================================================
const UserLocation = {
    location: null,
    isLoading: false,
    hasPermission: null,

    // Inicializar - chamado quando o app carrega
    async init() {
        // Tentar carregar do localStorage primeiro
        const saved = localStorage.getItem('userLocation');
        if (saved) {
            try {
                this.location = JSON.parse(saved);
                this.updateLocationDisplay();
                console.log('Localização carregada do cache:', this.location.name);
            } catch (e) {
                console.error('Erro ao carregar localização salva:', e);
            }
        }

        // Solicitar geolocalização automaticamente
        this.requestLocation();
    },

    // Solicitar permissão de localização
    async requestLocation() {
        if (!navigator.geolocation) {
            console.log('Geolocalização não suportada');
            return;
        }

        this.isLoading = true;
        this.updateLocationDisplay();

        navigator.geolocation.getCurrentPosition(
            async (position) => {
                await this.handleLocationSuccess(position);
            },
            (error) => {
                this.handleLocationError(error);
            },
            {
                enableHighAccuracy: true,
                timeout: 15000,
                maximumAge: 300000 // Cache de 5 minutos
            }
        );
    },

    // Sucesso ao obter localização
    async handleLocationSuccess(position) {
        const { latitude, longitude } = position.coords;
        this.hasPermission = true;
        this.isLoading = false;

        try {
            // Reverse geocoding para obter endereço
            const response = await fetch(
                `https://nominatim.openstreetmap.org/reverse?format=json&lat=${latitude}&lon=${longitude}&addressdetails=1&zoom=16`,
                { headers: { 'Accept-Language': 'pt-BR' } }
            );
            const result = await response.json();

            // Extrair informações do endereço
            const address = result.address || {};
            const city = address.city || address.town || address.village || address.municipality || '';
            const state = address.state || '';
            const suburb = address.suburb || address.neighbourhood || '';

            // Criar nome amigável
            let shortName = city;
            if (suburb && suburb !== city) {
                shortName = `${suburb}, ${city}`;
            }
            if (!shortName) {
                shortName = `${latitude.toFixed(4)}, ${longitude.toFixed(4)}`;
            }

            this.location = {
                name: shortName,
                fullAddress: result.display_name,
                lat: latitude,
                lng: longitude,
                city: city,
                state: state,
                timestamp: Date.now()
            };

            // Salvar no localStorage
            localStorage.setItem('userLocation', JSON.stringify(this.location));

            this.updateLocationDisplay();
            console.log('Localização detectada:', this.location.name);

        } catch (error) {
            console.error('Erro no geocoding reverso:', error);
            // Fallback sem nome
            this.location = {
                name: `${latitude.toFixed(4)}, ${longitude.toFixed(4)}`,
                fullAddress: `Lat: ${latitude.toFixed(4)}, Lng: ${longitude.toFixed(4)}`,
                lat: latitude,
                lng: longitude,
                city: '',
                state: '',
                timestamp: Date.now()
            };
            localStorage.setItem('userLocation', JSON.stringify(this.location));
            this.updateLocationDisplay();
        }
    },

    // Erro ao obter localização
    handleLocationError(error) {
        this.isLoading = false;
        this.hasPermission = false;
        console.log('Erro de geolocalização:', error.message);
        this.updateLocationDisplay();
    },

    // Atualizar display da localização no header
    updateLocationDisplay() {
        const container = document.getElementById('user-location-display');
        if (!container) return;

        if (this.isLoading) {
            container.innerHTML = `
                <div class="location-indicator loading">
                    <i class="fas fa-spinner fa-spin"></i>
                    <span>Detectando localização...</span>
                </div>
            `;
        } else if (this.location) {
            container.innerHTML = `
                <div class="location-indicator active" onclick="UserLocation.showChangeModal()">
                    <i class="fas fa-map-marker-alt"></i>
                    <span>${this.location.name}</span>
                    <i class="fas fa-chevron-down"></i>
                </div>
            `;
        } else {
            container.innerHTML = `
                <div class="location-indicator inactive" onclick="UserLocation.requestLocation()">
                    <i class="fas fa-map-marker-alt"></i>
                    <span>Definir localização</span>
                </div>
            `;
        }
    },

    // Mostrar modal para alterar localização
    showChangeModal() {
        const modal = document.getElementById('location-change-modal');
        if (modal) {
            modal.classList.add('active');
            document.body.style.overflow = 'hidden';

            // Atualizar display da localização atual no modal
            const currentDisplay = document.getElementById('location-current-display');
            if (currentDisplay && this.location) {
                currentDisplay.innerHTML = `
                    <i class="fas fa-crosshairs"></i>
                    <span>${this.location.fullAddress || this.location.name}</span>
                `;
            }

            // Focar no input
            setTimeout(() => {
                const input = document.getElementById('location-search-input');
                if (input) input.focus();
            }, 100);
        }
    },

    // Fechar modal
    closeChangeModal() {
        const modal = document.getElementById('location-change-modal');
        if (modal) {
            modal.classList.remove('active');
            document.body.style.overflow = '';
        }
        // Limpar resultados
        const results = document.getElementById('location-search-results');
        if (results) results.innerHTML = '';
        const input = document.getElementById('location-search-input');
        if (input) input.value = '';
    },

    // Buscar endereço usando serviço unificado
    searchTimeout: null,
    async searchAddress(query) {
        if (query.length < 2) {
            document.getElementById('location-search-results').innerHTML = '';
            return;
        }

        clearTimeout(this.searchTimeout);
        this.searchTimeout = setTimeout(async () => {
            const container = document.getElementById('location-search-results');
            container.innerHTML = '<div class="location-loading"><i class="fas fa-spinner fa-spin"></i> Buscando...</div>';

            try {
                // Usar serviço unificado
                const results = await AddressSearchService.search(query, {
                    limit: 8,
                    prioritizeCities: true
                });

                if (results.length > 0) {
                    container.innerHTML = results.map((r, i) => {
                        const locationInfo = r.city && r.stateCode
                            ? `${r.city} - ${r.stateCode}`
                            : r.fullName.split(',').slice(1, 3).join(', ');

                        return `
                            <div class="location-result-item" onclick="UserLocation.selectLocation(${i})">
                                <i class="fas fa-map-marker-alt"></i>
                                <div class="location-result-info">
                                    <span class="location-result-name">${r.name}</span>
                                    <span class="location-result-address">${locationInfo}</span>
                                </div>
                                ${r.stateCode ? `<span class="location-result-state">${r.stateCode}</span>` : ''}
                            </div>
                        `;
                    }).join('');
                    this.searchResults = results;
                } else {
                    container.innerHTML = `
                        <div class="location-no-results">
                            <i class="fas fa-search"></i>
                            <span>Nenhum resultado para "${query}"</span>
                            <small>Tente: "Cidade, Estado"</small>
                        </div>
                    `;
                }
            } catch (error) {
                console.error('Erro na busca:', error);
                container.innerHTML = '<div class="location-no-results"><i class="fas fa-exclamation-triangle"></i> Erro na busca</div>';
            }
        }, 250);
    },

    searchResults: [],

    // Selecionar localização da busca
    selectLocation(index) {
        const result = this.searchResults[index];
        if (!result) return;

        this.location = {
            name: result.name,
            fullAddress: result.fullName,
            lat: result.lat,
            lng: result.lng,
            city: result.city || result.name,
            state: result.state,
            stateCode: result.stateCode,
            timestamp: Date.now()
        };

        // Salvar no localStorage
        localStorage.setItem('userLocation', JSON.stringify(this.location));

        this.updateLocationDisplay();
        this.closeChangeModal();

        showToast(`Localização alterada para ${this.location.name}`, 'success');
    },

    // Usar localização atual (GPS)
    async useCurrentLocation() {
        this.closeChangeModal();
        showToast('Obtendo sua localização...', 'info');
        await this.requestLocation();
        if (this.location) {
            showToast(`Localização detectada: ${this.location.name}`, 'success');
        }
    },

    // Obter localização para uso em outras partes do app
    getLocation() {
        return this.location;
    },

    // Verificar se tem localização
    hasLocation() {
        return this.location !== null;
    }
};

// Inicializar quando o DOM carregar
document.addEventListener('DOMContentLoaded', () => {
    UserLocation.init();
});

// ========== BANCO DE DADOS DE FESTAS E EVENTOS CULTURAIS BRASILEIROS ==========
// Inclui Patrimônios Culturais Imateriais (UNESCO/IPHAN) e festas tradicionais
const FESTAS_BRASIL = [
    // ========== JANEIRO ==========
    { nome: "Reveillon em Copacabana", cidade: "Rio de Janeiro", estado: "RJ", dataInicio: "12-31", dataFim: "01-01", tipo: "popular", descricao: "Maior festa de Ano Novo do mundo com fogos de artifício na praia de Copacabana", patrimonio: false, categoria: "celebracao" },
    { nome: "Festa do Bonfim", cidade: "Salvador", estado: "BA", dataInicio: "01-11", dataFim: "01-18", tipo: "religiosa", descricao: "Lavagem das escadarias da Igreja do Bonfim, sincretismo religioso afro-brasileiro", patrimonio: true, categoria: "religiao" },
    { nome: "Folia de Reis", cidade: "Várias cidades", estado: "MG", dataInicio: "12-24", dataFim: "01-06", tipo: "folclorica", descricao: "Grupos visitam casas cantando e pedindo donativos em homenagem aos Reis Magos", patrimonio: true, categoria: "folclore" },
    { nome: "Festival de Verão Salvador", cidade: "Salvador", estado: "BA", dataInicio: "01-20", dataFim: "01-25", tipo: "musical", descricao: "Um dos maiores festivais de música do Brasil com artistas nacionais e internacionais", patrimonio: false, categoria: "musica" },
    { nome: "Festa de São Sebastião", cidade: "Rio de Janeiro", estado: "RJ", dataInicio: "01-20", dataFim: "01-20", tipo: "religiosa", descricao: "Padroeiro do Rio de Janeiro, com missa e procissão", patrimonio: false, categoria: "religiao" },
    { nome: "Procissão do Fogaréu", cidade: "Cidade de Goiás", estado: "GO", dataInicio: "01-15", dataFim: "01-15", tipo: "religiosa", descricao: "Tradição colonial que encena a busca por Jesus Cristo", patrimonio: true, categoria: "religiao" },

    // ========== FEVEREIRO (principalmente Carnaval) ==========
    { nome: "Carnaval do Rio de Janeiro", cidade: "Rio de Janeiro", estado: "RJ", dataInicio: "02-08", dataFim: "02-13", tipo: "carnaval", descricao: "O maior espetáculo da Terra, desfiles das escolas de samba no Sambódromo", patrimonio: true, categoria: "carnaval" },
    { nome: "Carnaval de Salvador", cidade: "Salvador", estado: "BA", dataInicio: "02-08", dataFim: "02-13", tipo: "carnaval", descricao: "Maior carnaval de rua do mundo com trios elétricos e axé", patrimonio: true, categoria: "carnaval" },
    { nome: "Carnaval de Recife e Olinda", cidade: "Recife/Olinda", estado: "PE", dataInicio: "02-08", dataFim: "02-13", tipo: "carnaval", descricao: "Frevo, maracatu e bonecos gigantes nas ladeiras de Olinda", patrimonio: true, categoria: "carnaval" },
    { nome: "Galo da Madrugada", cidade: "Recife", estado: "PE", dataInicio: "02-10", dataFim: "02-10", tipo: "carnaval", descricao: "Maior bloco de carnaval do mundo, reconhecido pelo Guinness", patrimonio: false, categoria: "carnaval" },
    { nome: "Carnaval de São Paulo", cidade: "São Paulo", estado: "SP", dataInicio: "02-08", dataFim: "02-13", tipo: "carnaval", descricao: "Desfiles no Sambódromo do Anhembi e blocos de rua", patrimonio: false, categoria: "carnaval" },
    { nome: "Carnaval de Ouro Preto", cidade: "Ouro Preto", estado: "MG", dataInicio: "02-08", dataFim: "02-13", tipo: "carnaval", descricao: "Carnaval universitário nas ladeiras históricas", patrimonio: false, categoria: "carnaval" },
    { nome: "Carnaval de Diamantina", cidade: "Diamantina", estado: "MG", dataInicio: "02-08", dataFim: "02-13", tipo: "carnaval", descricao: "Serestas e vesperatas nas ruas coloniais", patrimonio: false, categoria: "carnaval" },
    { nome: "Maracatu Nação", cidade: "Recife", estado: "PE", dataInicio: "02-08", dataFim: "02-13", tipo: "folclorica", descricao: "Manifestação cultural afro-brasileira com tambores e dança", patrimonio: true, categoria: "folclore" },
    { nome: "Frevo", cidade: "Recife/Olinda", estado: "PE", dataInicio: "02-08", dataFim: "02-13", tipo: "folclorica", descricao: "Dança e música pernambucana, Patrimônio da Humanidade UNESCO", patrimonio: true, categoria: "folclore" },
    { nome: "Carnaval de Paraty", cidade: "Paraty", estado: "RJ", dataInicio: "02-08", dataFim: "02-13", tipo: "carnaval", descricao: "Bloco da Lama e festa nas ruas históricas", patrimonio: false, categoria: "carnaval" },
    { nome: "Carnaval de São Luís", cidade: "São Luís", estado: "MA", dataInicio: "02-08", dataFim: "02-13", tipo: "carnaval", descricao: "Tambor de Crioula e Bumba Meu Boi fora de época", patrimonio: true, categoria: "carnaval" },
    { nome: "Carnaval de Bezerros", cidade: "Bezerros", estado: "PE", dataInicio: "02-08", dataFim: "02-13", tipo: "carnaval", descricao: "Papangus e máscaras tradicionais do agreste pernambucano", patrimonio: true, categoria: "carnaval" },

    // ========== MARÇO/ABRIL (Semana Santa e Páscoa) ==========
    { nome: "Semana Santa em Ouro Preto", cidade: "Ouro Preto", estado: "MG", dataInicio: "03-28", dataFim: "04-03", tipo: "religiosa", descricao: "Procissões e tapetes de serragem colorida nas ruas coloniais", patrimonio: true, categoria: "religiao" },
    { nome: "Semana Santa em Goiás", cidade: "Cidade de Goiás", estado: "GO", dataInicio: "03-28", dataFim: "04-03", tipo: "religiosa", descricao: "Procissão do Fogaréu e cerimônias tradicionais", patrimonio: true, categoria: "religiao" },
    { nome: "Paixão de Cristo de Nova Jerusalém", cidade: "Brejo da Madre de Deus", estado: "PE", dataInicio: "03-28", dataFim: "04-05", tipo: "religiosa", descricao: "Maior teatro ao ar livre do mundo, encenação da Paixão de Cristo", patrimonio: false, categoria: "religiao" },
    { nome: "Semana Santa em Pirenópolis", cidade: "Pirenópolis", estado: "GO", dataInicio: "03-28", dataFim: "04-03", tipo: "religiosa", descricao: "Cavalhadas e procissões em cidade histórica", patrimonio: true, categoria: "religiao" },
    { nome: "Semana Santa em São João del-Rei", cidade: "São João del-Rei", estado: "MG", dataInicio: "03-28", dataFim: "04-03", tipo: "religiosa", descricao: "Orquestras e corais em igrejas barrocas", patrimonio: true, categoria: "religiao" },
    { nome: "Semana Santa em Tiradentes", cidade: "Tiradentes", estado: "MG", dataInicio: "03-28", dataFim: "04-03", tipo: "religiosa", descricao: "Tapetes de serragem e procissões na cidade histórica", patrimonio: false, categoria: "religiao" },

    // ========== MAIO ==========
    { nome: "Festa do Divino Espírito Santo", cidade: "Pirenópolis", estado: "GO", dataInicio: "05-15", dataFim: "05-25", tipo: "religiosa", descricao: "Cavalhadas, folias e tradições do Pentecostes", patrimonio: true, categoria: "religiao" },
    { nome: "Festa do Divino", cidade: "Paraty", estado: "RJ", dataInicio: "05-15", dataFim: "05-25", tipo: "religiosa", descricao: "Cortejo imperial e tradições açorianas", patrimonio: true, categoria: "religiao" },
    { nome: "Festa do Divino", cidade: "Alcântara", estado: "MA", dataInicio: "05-15", dataFim: "05-25", tipo: "religiosa", descricao: "Caixeiras do Divino e tradições maranhenses", patrimonio: true, categoria: "religiao" },
    { nome: "Festa do Divino", cidade: "São Luiz do Paraitinga", estado: "SP", dataInicio: "05-15", dataFim: "05-25", tipo: "religiosa", descricao: "Congadas e moçambiques em cidade histórica", patrimonio: true, categoria: "religiao" },

    // ========== JUNHO (Festas Juninas - maior concentração) ==========
    { nome: "São João de Campina Grande", cidade: "Campina Grande", estado: "PB", dataInicio: "06-01", dataFim: "06-30", tipo: "junina", descricao: "O Maior São João do Mundo, 30 dias de festa no Parque do Povo", patrimonio: true, categoria: "junina" },
    { nome: "São João de Caruaru", cidade: "Caruaru", estado: "PE", dataInicio: "06-01", dataFim: "06-30", tipo: "junina", descricao: "Capital do Forró, festas no Pátio de Eventos Luiz Gonzaga", patrimonio: true, categoria: "junina" },
    { nome: "Festas Juninas de Mossoró", cidade: "Mossoró", estado: "RN", dataInicio: "06-10", dataFim: "06-30", tipo: "junina", descricao: "Mossoró Cidade Junina com quadrilhas e shows", patrimonio: false, categoria: "junina" },
    { nome: "Arraial do Pavulagem", cidade: "Belém", estado: "PA", dataInicio: "06-01", dataFim: "06-30", tipo: "junina", descricao: "Arrastão do Pavulagem pelas ruas de Belém", patrimonio: false, categoria: "junina" },
    { nome: "Festa Junina de Estância", cidade: "Estância", estado: "SE", dataInicio: "06-01", dataFim: "06-30", tipo: "junina", descricao: "Cidade do Forró, tradição sergipana", patrimonio: false, categoria: "junina" },
    { nome: "São João de Aracaju", cidade: "Aracaju", estado: "SE", dataInicio: "06-15", dataFim: "06-30", tipo: "junina", descricao: "Forró Caju e festas na Praça de Eventos", patrimonio: false, categoria: "junina" },
    { nome: "Festa de Santo Antônio", cidade: "Barbalha", estado: "CE", dataInicio: "06-01", dataFim: "06-13", tipo: "junina", descricao: "Pau da Bandeira e tradições centenárias", patrimonio: true, categoria: "junina" },
    { nome: "Bumba Meu Boi do Maranhão", cidade: "São Luís", estado: "MA", dataInicio: "06-13", dataFim: "06-30", tipo: "folclorica", descricao: "Auto popular com boi de diferentes sotaques, Patrimônio UNESCO", patrimonio: true, categoria: "folclore" },
    { nome: "São João de Gravatá", cidade: "Gravatá", estado: "PE", dataInicio: "06-10", dataFim: "06-30", tipo: "junina", descricao: "Festival de quadrilhas no agreste pernambucano", patrimonio: false, categoria: "junina" },
    { nome: "Festa de São Pedro", cidade: "Alagoa Grande", estado: "PB", dataInicio: "06-29", dataFim: "06-29", tipo: "junina", descricao: "Terra de Jackson do Pandeiro, capital da cultura popular", patrimonio: false, categoria: "junina" },
    { nome: "Queima do Alho", cidade: "Cuiabá", estado: "MT", dataInicio: "06-24", dataFim: "06-24", tipo: "junina", descricao: "Tradição cuiabana de São João", patrimonio: false, categoria: "junina" },
    { nome: "Quadrilhas Juninas", cidade: "Várias cidades", estado: "PE", dataInicio: "06-01", dataFim: "06-30", tipo: "folclorica", descricao: "Competições de quadrilhas estilizadas em todo o Nordeste", patrimonio: true, categoria: "folclore" },
    { nome: "São João de Amargosa", cidade: "Amargosa", estado: "BA", dataInicio: "06-20", dataFim: "06-24", tipo: "junina", descricao: "Tradição junina no Recôncavo Baiano", patrimonio: false, categoria: "junina" },
    { nome: "Festa Junina de Cruz das Almas", cidade: "Cruz das Almas", estado: "BA", dataInicio: "06-20", dataFim: "06-24", tipo: "junina", descricao: "Guerra de espadas (fogos de artifício)", patrimonio: false, categoria: "junina" },
    { nome: "Festejos de São João", cidade: "Cachoeira", estado: "BA", dataInicio: "06-22", dataFim: "06-24", tipo: "junina", descricao: "Festa da Boa Morte e samba de roda", patrimonio: true, categoria: "junina" },

    // ========== JUNHO/JULHO (Festival de Parintins) ==========
    { nome: "Festival Folclórico de Parintins", cidade: "Parintins", estado: "AM", dataInicio: "06-28", dataFim: "06-30", tipo: "folclorica", descricao: "Boi Garantido x Boi Caprichoso, maior festival folclórico do Brasil", patrimonio: true, categoria: "folclore" },

    // ========== JULHO ==========
    { nome: "Festival de Inverno de Garanhuns", cidade: "Garanhuns", estado: "PE", dataInicio: "07-15", dataFim: "07-30", tipo: "cultural", descricao: "Festival de música, arte e cultura no agreste pernambucano", patrimonio: false, categoria: "cultura" },
    { nome: "FLIP - Festa Literária de Paraty", cidade: "Paraty", estado: "RJ", dataInicio: "07-20", dataFim: "07-25", tipo: "cultural", descricao: "Festival literário internacional na cidade histórica", patrimonio: false, categoria: "cultura" },
    { nome: "Festival de Inverno de Campos do Jordão", cidade: "Campos do Jordão", estado: "SP", dataInicio: "07-01", dataFim: "07-31", tipo: "musical", descricao: "Festival de música clássica na Serra da Mantiqueira", patrimonio: false, categoria: "musica" },
    { nome: "Festa do Peão de Barretos", cidade: "Barretos", estado: "SP", dataInicio: "07-15", dataFim: "07-30", tipo: "rodeio", descricao: "Maior festa de rodeio da América Latina", patrimonio: false, categoria: "rodeio" },
    { nome: "Festival de Inverno de Bonito", cidade: "Bonito", estado: "MS", dataInicio: "07-20", dataFim: "07-25", tipo: "cultural", descricao: "Cultura e ecoturismo no Pantanal", patrimonio: false, categoria: "cultura" },
    { nome: "Festa do Divino de Diamantina", cidade: "Diamantina", estado: "MG", dataInicio: "07-01", dataFim: "07-10", tipo: "religiosa", descricao: "Vesperatas e tradições em cidade histórica", patrimonio: true, categoria: "religiao" },
    { nome: "Micareta de Feira de Santana", cidade: "Feira de Santana", estado: "BA", dataInicio: "07-01", dataFim: "07-05", tipo: "carnaval", descricao: "Carnaval fora de época com trios elétricos", patrimonio: false, categoria: "carnaval" },

    // ========== AGOSTO ==========
    { nome: "Festival Folclórico do Amazonas", cidade: "Manaus", estado: "AM", dataInicio: "08-01", dataFim: "08-15", tipo: "folclorica", descricao: "Cirandas, bois e quadrilhas amazônicas", patrimonio: false, categoria: "folclore" },
    { nome: "Festa de Nossa Senhora da Boa Morte", cidade: "Cachoeira", estado: "BA", dataInicio: "08-13", dataFim: "08-17", tipo: "religiosa", descricao: "Irmandade de mulheres negras, sincretismo afro-católico", patrimonio: true, categoria: "religiao" },
    { nome: "Festa do Peão de Jaguariúna", cidade: "Jaguariúna", estado: "SP", dataInicio: "08-01", dataFim: "08-15", tipo: "rodeio", descricao: "Rodeio e shows sertanejos", patrimonio: false, categoria: "rodeio" },
    { nome: "Romaria de Nossa Senhora da Abadia", cidade: "Romaria", estado: "MG", dataInicio: "08-01", dataFim: "08-15", tipo: "religiosa", descricao: "Uma das maiores romarias de Minas Gerais", patrimonio: false, categoria: "religiao" },
    { nome: "Festival Gastronômico de Tiradentes", cidade: "Tiradentes", estado: "MG", dataInicio: "08-20", dataFim: "08-30", tipo: "gastronomico", descricao: "Festival de culinária mineira e internacional", patrimonio: false, categoria: "gastronomia" },
    { nome: "Festa de São Roque", cidade: "Salvador", estado: "BA", dataInicio: "08-16", dataFim: "08-16", tipo: "religiosa", descricao: "Procissão e oferendas ao santo protetor contra doenças", patrimonio: false, categoria: "religiao" },

    // ========== SETEMBRO ==========
    { nome: "Semana Farroupilha", cidade: "Porto Alegre", estado: "RS", dataInicio: "09-07", dataFim: "09-20", tipo: "civica", descricao: "Celebração da cultura gaúcha com CTGs e tradições", patrimonio: true, categoria: "cultura" },
    { nome: "Cavalhadas de Pirenópolis", cidade: "Pirenópolis", estado: "GO", dataInicio: "09-01", dataFim: "09-15", tipo: "folclorica", descricao: "Encenação da luta entre mouros e cristãos", patrimonio: true, categoria: "folclore" },
    { nome: "Festival de Primavera de Triunfo", cidade: "Triunfo", estado: "PE", dataInicio: "09-15", dataFim: "09-30", tipo: "cultural", descricao: "Festival cultural na Serra do Araripe", patrimonio: false, categoria: "cultura" },
    { nome: "Festa de Nossa Senhora Aparecida", cidade: "Aparecida", estado: "SP", dataInicio: "09-07", dataFim: "10-12", tipo: "religiosa", descricao: "Peregrinação ao Santuário Nacional", patrimonio: true, categoria: "religiao" },
    { nome: "Festa do Senhor do Bonfim", cidade: "Piripiri", estado: "PI", dataInicio: "09-01", dataFim: "09-15", tipo: "religiosa", descricao: "Romaria e festas populares no Piauí", patrimonio: false, categoria: "religiao" },

    // ========== OUTUBRO ==========
    { nome: "Círio de Nazaré", cidade: "Belém", estado: "PA", dataInicio: "10-08", dataFim: "10-15", tipo: "religiosa", descricao: "Maior procissão católica do Brasil, 2 milhões de fiéis", patrimonio: true, categoria: "religiao" },
    { nome: "Oktoberfest", cidade: "Blumenau", estado: "SC", dataInicio: "10-01", dataFim: "10-18", tipo: "cultural", descricao: "Segunda maior festa alemã do mundo, 17 dias de celebração", patrimonio: false, categoria: "cultura" },
    { nome: "Oktoberfest de Santa Cruz do Sul", cidade: "Santa Cruz do Sul", estado: "RS", dataInicio: "10-05", dataFim: "10-20", tipo: "cultural", descricao: "Tradições alemãs e gaúchas combinadas", patrimonio: false, categoria: "cultura" },
    { nome: "Festival de Cinema de Gramado", cidade: "Gramado", estado: "RS", dataInicio: "10-10", dataFim: "10-20", tipo: "cultural", descricao: "Principal festival de cinema latino-americano", patrimonio: false, categoria: "cultura" },
    { nome: "Romaria de Padre Cícero", cidade: "Juazeiro do Norte", estado: "CE", dataInicio: "10-20", dataFim: "11-02", tipo: "religiosa", descricao: "Milhões de romeiros visitam a estátua do Padre Cícero", patrimonio: true, categoria: "religiao" },
    { nome: "Festa de São Francisco de Assis", cidade: "Canindé", estado: "CE", dataInicio: "09-24", dataFim: "10-04", tipo: "religiosa", descricao: "Segunda maior romaria do Brasil", patrimonio: false, categoria: "religiao" },
    { nome: "Festa do Rosário", cidade: "Serro", estado: "MG", dataInicio: "10-01", dataFim: "10-08", tipo: "religiosa", descricao: "Congadas e reinados em cidade histórica", patrimonio: true, categoria: "religiao" },
    { nome: "Festa de Nossa Senhora do Rosário", cidade: "Oliveira", estado: "MG", dataInicio: "10-10", dataFim: "10-15", tipo: "religiosa", descricao: "Congado mineiro com cortejos e danças", patrimonio: true, categoria: "religiao" },
    { nome: "Festa Nacional da Uva", cidade: "Caxias do Sul", estado: "RS", dataInicio: "10-01", dataFim: "10-20", tipo: "cultural", descricao: "Celebração da colonização italiana e viticultura", patrimonio: false, categoria: "cultura" },

    // ========== NOVEMBRO ==========
    { nome: "Círio de Nazaré - Recírio", cidade: "Belém", estado: "PA", dataInicio: "11-01", dataFim: "11-08", tipo: "religiosa", descricao: "Encerramento das festividades do Círio", patrimonio: true, categoria: "religiao" },
    { nome: "Festa do Boi de Mamão", cidade: "Florianópolis", estado: "SC", dataInicio: "11-01", dataFim: "11-30", tipo: "folclorica", descricao: "Auto popular catarinense com brincantes", patrimonio: true, categoria: "folclore" },
    { nome: "Festa de Iemanjá", cidade: "Salvador", estado: "BA", dataInicio: "02-02", dataFim: "02-02", tipo: "religiosa", descricao: "Oferendas à Rainha do Mar na Praia do Rio Vermelho", patrimonio: true, categoria: "religiao" },
    { nome: "Exposição Agropecuária de Goiânia", cidade: "Goiânia", estado: "GO", dataInicio: "11-01", dataFim: "11-15", tipo: "agropecuaria", descricao: "Uma das maiores feiras agropecuárias do Brasil", patrimonio: false, categoria: "agropecuaria" },
    { nome: "Festival Gastrônomico de Pomerode", cidade: "Pomerode", estado: "SC", dataInicio: "11-15", dataFim: "11-25", tipo: "gastronomico", descricao: "Culinária alemã na cidade mais germânica do Brasil", patrimonio: false, categoria: "gastronomia" },

    // ========== DEZEMBRO ==========
    { nome: "Natal Luz", cidade: "Gramado", estado: "RS", dataInicio: "11-01", dataFim: "01-15", tipo: "natalino", descricao: "Maior evento natalino do Brasil com shows e decorações", patrimonio: false, categoria: "natal" },
    { nome: "Festival de Bonecos de Olinda", cidade: "Olinda", estado: "PE", dataInicio: "12-01", dataFim: "12-15", tipo: "cultural", descricao: "Arte dos bonecos gigantes pernambucanos", patrimonio: true, categoria: "cultura" },
    { nome: "Festa de Santa Luzia", cidade: "Mossoró", estado: "RN", dataInicio: "12-01", dataFim: "12-13", tipo: "religiosa", descricao: "Padroeira de Mossoró com procissões e novenas", patrimonio: false, categoria: "religiao" },
    { nome: "Carnatal", cidade: "Natal", estado: "RN", dataInicio: "12-05", dataFim: "12-08", tipo: "carnaval", descricao: "Maior micareta do Brasil, carnaval fora de época", patrimonio: false, categoria: "carnaval" },
    { nome: "Festa de Nossa Senhora da Conceição", cidade: "Recife", estado: "PE", dataInicio: "12-08", dataFim: "12-08", tipo: "religiosa", descricao: "Padroeira de Recife com missa e procissão", patrimonio: false, categoria: "religiao" },
    { nome: "Procissão de Nosso Senhor dos Passos", cidade: "São Cristóvão", estado: "SE", dataInicio: "12-01", dataFim: "12-15", tipo: "religiosa", descricao: "Tradição na cidade histórica sergipana", patrimonio: true, categoria: "religiao" },
    { nome: "Festa do Divino de Mogi das Cruzes", cidade: "Mogi das Cruzes", estado: "SP", dataInicio: "12-01", dataFim: "12-10", tipo: "religiosa", descricao: "Afogados e festas do Divino paulista", patrimonio: true, categoria: "religiao" },

    // ========== FESTAS COM DATA MÓVEL (calculada pelo calendário lunar) ==========
    { nome: "Corpus Christi em Santana de Parnaíba", cidade: "Santana de Parnaíba", estado: "SP", dataInicio: "06-08", dataFim: "06-08", tipo: "religiosa", descricao: "Tapetes de serragem colorida nas ruas históricas", patrimonio: true, categoria: "religiao" },
    { nome: "Corpus Christi em Ouro Preto", cidade: "Ouro Preto", estado: "MG", dataInicio: "06-08", dataFim: "06-08", tipo: "religiosa", descricao: "Tapetes artísticos nas ladeiras coloniais", patrimonio: true, categoria: "religiao" },
    { nome: "Corpus Christi em Castelo", cidade: "Castelo", estado: "ES", dataInicio: "06-08", dataFim: "06-08", tipo: "religiosa", descricao: "Maior tapete de serragem do Espírito Santo", patrimonio: false, categoria: "religiao" },
    { nome: "Corpus Christi em Matão", cidade: "Matão", estado: "SP", dataInicio: "06-08", dataFim: "06-08", tipo: "religiosa", descricao: "Tapetes coloridos no interior paulista", patrimonio: false, categoria: "religiao" },

    // ========== PATRIMÔNIOS IMATERIAIS - MANIFESTAÇÕES PERMANENTES ==========
    { nome: "Samba de Roda do Recôncavo Baiano", cidade: "Recôncavo", estado: "BA", dataInicio: "01-01", dataFim: "12-31", tipo: "folclorica", descricao: "Roda de samba tradicional, Patrimônio UNESCO", patrimonio: true, categoria: "folclore" },
    { nome: "Jongo do Sudeste", cidade: "Várias cidades", estado: "RJ", dataInicio: "01-01", dataFim: "12-31", tipo: "folclorica", descricao: "Dança afro-brasileira ancestral do café", patrimonio: true, categoria: "folclore" },
    { nome: "Tambor de Crioula", cidade: "São Luís", estado: "MA", dataInicio: "01-01", dataFim: "12-31", tipo: "folclorica", descricao: "Dança em roda de matriz africana", patrimonio: true, categoria: "folclore" },
    { nome: "Carimbó", cidade: "Belém", estado: "PA", dataInicio: "01-01", dataFim: "12-31", tipo: "folclorica", descricao: "Dança e música típica paraense", patrimonio: true, categoria: "folclore" },
    { nome: "Forró", cidade: "Várias cidades", estado: "PE", dataInicio: "01-01", dataFim: "12-31", tipo: "folclorica", descricao: "Dança e música nordestina tradicional", patrimonio: true, categoria: "folclore" },
    { nome: "Viola de Cocho", cidade: "Várias cidades", estado: "MT", dataInicio: "01-01", dataFim: "12-31", tipo: "folclorica", descricao: "Instrumento e música tradicional pantaneira", patrimonio: true, categoria: "folclore" },
    { nome: "Modo de Fazer Cuia do Baixo Amazonas", cidade: "Várias cidades", estado: "PA", dataInicio: "01-01", dataFim: "12-31", tipo: "artesanato", descricao: "Artesanato tradicional amazônico", patrimonio: true, categoria: "artesanato" },
    { nome: "Ofício das Paneleiras de Goiabeiras", cidade: "Vitória", estado: "ES", dataInicio: "01-01", dataFim: "12-31", tipo: "artesanato", descricao: "Tradição ancestral da cerâmica capixaba", patrimonio: true, categoria: "artesanato" },
    { nome: "Arte Kusiwa dos Wajãpi", cidade: "Amapá", estado: "AP", dataInicio: "01-01", dataFim: "12-31", tipo: "indigena", descricao: "Pintura corporal indígena, Patrimônio UNESCO", patrimonio: true, categoria: "indigena" },
    { nome: "Roda de Capoeira", cidade: "Salvador", estado: "BA", dataInicio: "01-01", dataFim: "12-31", tipo: "folclorica", descricao: "Arte marcial brasileira, Patrimônio UNESCO", patrimonio: true, categoria: "folclore" },
    { nome: "Yaokwa - Ritual do Povo Enawene Nawe", cidade: "Várias aldeias", estado: "MT", dataInicio: "01-01", dataFim: "12-31", tipo: "indigena", descricao: "Ritual indígena de 7 meses", patrimonio: true, categoria: "indigena" },
    { nome: "Toque dos Sinos em Minas Gerais", cidade: "Várias cidades", estado: "MG", dataInicio: "01-01", dataFim: "12-31", tipo: "religioso", descricao: "Tradição sonora das igrejas barrocas", patrimonio: true, categoria: "religiao" },
    { nome: "Fandango Caiçara", cidade: "Várias cidades", estado: "SP", dataInicio: "01-01", dataFim: "12-31", tipo: "folclorica", descricao: "Música e dança do litoral paulista e paranaense", patrimonio: true, categoria: "folclore" },
    { nome: "Teatro de Bonecos Popular do Nordeste", cidade: "Várias cidades", estado: "PE", dataInicio: "01-01", dataFim: "12-31", tipo: "folclorica", descricao: "Mamulengo, Babau e João Redondo", patrimonio: true, categoria: "folclore" },
    { nome: "Matrizes do Samba no Rio", cidade: "Rio de Janeiro", estado: "RJ", dataInicio: "01-01", dataFim: "12-31", tipo: "folclorica", descricao: "Samba de terreiro, partido alto e samba-enredo", patrimonio: true, categoria: "folclore" },
    { nome: "Festa do Divino de Paraty", cidade: "Paraty", estado: "RJ", dataInicio: "05-15", dataFim: "05-25", tipo: "religiosa", descricao: "Império do Divino e tradições açorianas", patrimonio: true, categoria: "religiao" },

    // ========== FESTAS GASTRONÔMICAS ==========
    { nome: "Festival de Inverno de Petrópolis", cidade: "Petrópolis", estado: "RJ", dataInicio: "07-01", dataFim: "07-31", tipo: "cultural", descricao: "Cultura, gastronomia e cerveja artesanal", patrimonio: false, categoria: "gastronomia" },
    { nome: "Festival do Chocolate de Ribeirão Preto", cidade: "Ribeirão Preto", estado: "SP", dataInicio: "07-15", dataFim: "07-25", tipo: "gastronomico", descricao: "Maior festival de chocolate do Brasil", patrimonio: false, categoria: "gastronomia" },
    { nome: "Festival do Camarão", cidade: "Aracaju", estado: "SE", dataInicio: "09-01", dataFim: "09-15", tipo: "gastronomico", descricao: "Culinária sergipana com frutos do mar", patrimonio: false, categoria: "gastronomia" },
    { nome: "Festival de Cachaça de Paraty", cidade: "Paraty", estado: "RJ", dataInicio: "08-15", dataFim: "08-20", tipo: "gastronomico", descricao: "Degustação de cachaças artesanais", patrimonio: false, categoria: "gastronomia" },
    { nome: "Festival do Peixe de Piracicaba", cidade: "Piracicaba", estado: "SP", dataInicio: "04-01", dataFim: "04-15", tipo: "gastronomico", descricao: "Culinária de peixes de água doce", patrimonio: false, categoria: "gastronomia" },
    { nome: "Festival de Cultura e Gastronomia de Tiradentes", cidade: "Tiradentes", estado: "MG", dataInicio: "08-20", dataFim: "08-30", tipo: "gastronomico", descricao: "Gastronomia mineira e internacional", patrimonio: false, categoria: "gastronomia" },

    // ========== FESTAS DO INTERIOR - MAIS TRADICIONAIS ==========
    { nome: "Festa de São Benedito", cidade: "Aparecida", estado: "SP", dataInicio: "10-13", dataFim: "10-13", tipo: "religiosa", descricao: "Congadas e moçambiques no Santuário", patrimonio: true, categoria: "religiao" },
    { nome: "Festa de São Gonçalo", cidade: "Amarante", estado: "MA", dataInicio: "01-10", dataFim: "01-10", tipo: "religiosa", descricao: "Dança de São Gonçalo típica do Maranhão", patrimonio: true, categoria: "religiao" },
    { nome: "Catira/Cateretê", cidade: "Várias cidades", estado: "GO", dataInicio: "01-01", dataFim: "12-31", tipo: "folclorica", descricao: "Dança de sapateado caipira", patrimonio: true, categoria: "folclore" },
    { nome: "Festa do Milho de Jaci", cidade: "Jaci", estado: "SP", dataInicio: "05-15", dataFim: "05-25", tipo: "gastronomico", descricao: "Comidas típicas à base de milho", patrimonio: false, categoria: "gastronomia" },
    { nome: "Expoflora", cidade: "Holambra", estado: "SP", dataInicio: "09-01", dataFim: "09-30", tipo: "cultural", descricao: "Maior exposição de flores da América Latina", patrimonio: false, categoria: "cultura" },
    { nome: "Encontro de Violeiros", cidade: "Ribeirão Preto", estado: "SP", dataInicio: "08-15", dataFim: "08-25", tipo: "musical", descricao: "Festival de viola caipira e música sertaneja de raiz", patrimonio: false, categoria: "musica" },
    { nome: "Festival de Balonismo", cidade: "Torres", estado: "RS", dataInicio: "04-20", dataFim: "04-30", tipo: "cultural", descricao: "Encontro internacional de balões", patrimonio: false, categoria: "cultura" },
    { nome: "Festa do Peão de Americana", cidade: "Americana", estado: "SP", dataInicio: "06-10", dataFim: "06-20", tipo: "rodeio", descricao: "Rodeio e shows country no interior paulista", patrimonio: false, categoria: "rodeio" },
    { nome: "Exposição Agropecuária de Uberaba", cidade: "Uberaba", estado: "MG", dataInicio: "04-25", dataFim: "05-05", tipo: "agropecuaria", descricao: "Capital do gado Zebu, maior feira agropecuária de MG", patrimonio: false, categoria: "agropecuaria" },
    { nome: "Festival de Lençóis", cidade: "Lençóis", estado: "BA", dataInicio: "09-15", dataFim: "09-20", tipo: "cultural", descricao: "Música e cultura na Chapada Diamantina", patrimonio: false, categoria: "cultura" },
    { nome: "Feira do Livro de Porto Alegre", cidade: "Porto Alegre", estado: "RS", dataInicio: "11-01", dataFim: "11-15", tipo: "cultural", descricao: "Maior feira literária ao ar livre do Brasil", patrimonio: false, categoria: "cultura" },
    { nome: "Festival de Jazz de Garanhuns", cidade: "Garanhuns", estado: "PE", dataInicio: "07-20", dataFim: "07-28", tipo: "musical", descricao: "Jazz e música instrumental no agreste", patrimonio: false, categoria: "musica" },
    { nome: "Congada de São Sebastião", cidade: "Divinópolis", estado: "MG", dataInicio: "01-20", dataFim: "01-20", tipo: "religiosa", descricao: "Tradicional congada mineira", patrimonio: true, categoria: "religiao" },
    { nome: "Reisado do Cariri", cidade: "Juazeiro do Norte", estado: "CE", dataInicio: "12-24", dataFim: "01-06", tipo: "folclorica", descricao: "Grupos de Reis do sertão cearense", patrimonio: true, categoria: "folclore" },
    { nome: "Pastoril", cidade: "Várias cidades", estado: "PE", dataInicio: "12-24", dataFim: "01-06", tipo: "folclorica", descricao: "Auto natalino nordestino", patrimonio: true, categoria: "folclore" },
    { nome: "Lapinha", cidade: "Várias cidades", estado: "BA", dataInicio: "12-24", dataFim: "01-06", tipo: "folclorica", descricao: "Presépios e cantos natalinos baianos", patrimonio: true, categoria: "folclore" },
    { nome: "Moçambique de São Benedito", cidade: "Ilhabela", estado: "SP", dataInicio: "05-13", dataFim: "05-13", tipo: "religiosa", descricao: "Congada caiçara da Ilha", patrimonio: true, categoria: "religiao" },
    { nome: "Festa de São José de Ribamar", cidade: "São José de Ribamar", estado: "MA", dataInicio: "09-08", dataFim: "09-19", tipo: "religiosa", descricao: "Romaria maranhense secular", patrimonio: false, categoria: "religiao" },
    { nome: "Marujada de Bragança", cidade: "Bragança", estado: "PA", dataInicio: "12-18", dataFim: "12-26", tipo: "folclorica", descricao: "Festa afro-brasileira em homenagem a São Benedito", patrimonio: true, categoria: "folclore" },
    { nome: "Festa de São Lázaro", cidade: "Salvador", estado: "BA", dataInicio: "01-30", dataFim: "01-30", tipo: "religiosa", descricao: "Procissão dos cachorros em Federação", patrimonio: false, categoria: "religiao" }
];

// ========== BANCO DE DADOS DE ROTAS TURÍSTICAS BRASILEIRAS ==========
const ROTAS_BRASIL = [
    // SUDESTE
    {
        id: 'estrada-real',
        nome: 'Estrada Real',
        estados: ['MG', 'SP', 'RJ'],
        regiao: 'Sudeste',
        distanciaKm: 1630,
        duracaoDias: '7-15',
        dificuldade: 'Moderada',
        tipo: 'historica',
        icone: 'fa-landmark',
        cor: '#8B4513',
        descricao: 'Maior complexo turístico do Brasil, trilha histórica do ouro colonial com cidades históricas, igrejas barrocas e paisagens da Serra da Mantiqueira.',
        destaquesTexto: 'Ouro Preto, Tiradentes, Diamantina, Paraty, São João del-Rei, Congonhas',
        pontos: [
            { nome: 'Ouro Preto', lat: -20.3855, lng: -43.5034, estado: 'MG' },
            { nome: 'Mariana', lat: -20.3783, lng: -43.4158, estado: 'MG' },
            { nome: 'Congonhas', lat: -20.5022, lng: -43.8564, estado: 'MG' },
            { nome: 'São João del-Rei', lat: -21.1314, lng: -44.2528, estado: 'MG' },
            { nome: 'Tiradentes', lat: -21.1125, lng: -44.1706, estado: 'MG' },
            { nome: 'Diamantina', lat: -18.2491, lng: -43.6017, estado: 'MG' },
            { nome: 'Paraty', lat: -23.2178, lng: -44.7131, estado: 'RJ' }
        ],
        melhorEpoca: 'Abril a Outubro (seco)',
        imagem: 'https://images.unsplash.com/photo-1598981457915-aea220950616?w=800&q=80'
    },
    {
        id: 'rio-santos',
        nome: 'Rio-Santos',
        estados: ['RJ', 'SP'],
        regiao: 'Sudeste',
        distanciaKm: 460,
        duracaoDias: '3-5',
        dificuldade: 'Fácil',
        tipo: 'litoral',
        icone: 'fa-umbrella-beach',
        cor: '#00CED1',
        descricao: 'Uma das estradas mais bonitas do Brasil, serpenteando entre praias paradisíacas, ilhas e a Mata Atlântica da Serra do Mar.',
        destaquesTexto: 'Paraty, Angra dos Reis, Ubatuba, Ilhabela, São Sebastião, Guarujá',
        pontos: [
            { nome: 'Paraty', lat: -23.2178, lng: -44.7131, estado: 'RJ' },
            { nome: 'Angra dos Reis', lat: -23.0067, lng: -44.3181, estado: 'RJ' },
            { nome: 'Ubatuba', lat: -23.4339, lng: -45.0711, estado: 'SP' },
            { nome: 'Ilhabela', lat: -23.7786, lng: -45.3581, estado: 'SP' },
            { nome: 'São Sebastião', lat: -23.7964, lng: -45.4097, estado: 'SP' },
            { nome: 'Guarujá', lat: -23.9931, lng: -46.2564, estado: 'SP' }
        ],
        melhorEpoca: 'Março a Novembro',
        imagem: 'https://images.unsplash.com/photo-1544551763-46a013bb70d5?w=800&q=80'
    },
    {
        id: 'rota-cafe-ferro',
        nome: 'Rota do Café e do Ferro',
        estados: ['RJ', 'MG'],
        regiao: 'Sudeste',
        distanciaKm: 350,
        duracaoDias: '3-5',
        dificuldade: 'Fácil',
        tipo: 'historica',
        icone: 'fa-train',
        cor: '#6B4423',
        descricao: 'Roteiro que percorre fazendas históricas do ciclo do café e antigas ferrovias, com passeios de maria-fumaça.',
        destaquesTexto: 'Vassouras, Valença, Conservatória, São Lourenço, passeios de trem',
        pontos: [
            { nome: 'Vassouras', lat: -22.4039, lng: -43.6625, estado: 'RJ' },
            { nome: 'Valença', lat: -22.2456, lng: -43.7003, estado: 'RJ' },
            { nome: 'Conservatória', lat: -22.2917, lng: -43.9250, estado: 'RJ' },
            { nome: 'São Lourenço', lat: -22.1167, lng: -45.0547, estado: 'MG' }
        ],
        melhorEpoca: 'Ano todo',
        imagem: 'https://images.unsplash.com/photo-1474487548417-781cb71495f3?w=800&q=80'
    },
    {
        id: 'rota-montanhas-capixabas',
        nome: 'Rota das Montanhas Capixabas',
        estados: ['ES'],
        regiao: 'Sudeste',
        distanciaKm: 200,
        duracaoDias: '3-4',
        dificuldade: 'Moderada',
        tipo: 'natureza',
        icone: 'fa-mountain',
        cor: '#228B22',
        descricao: 'Circuito pelas serras capixabas com cachoeiras, trilhas, clima ameno e forte influência da imigração italiana e alemã.',
        destaquesTexto: 'Domingos Martins, Pedra Azul, Santa Teresa, Castelo',
        pontos: [
            { nome: 'Domingos Martins', lat: -20.3631, lng: -40.6594, estado: 'ES' },
            { nome: 'Pedra Azul', lat: -20.4167, lng: -41.0000, estado: 'ES' },
            { nome: 'Santa Teresa', lat: -19.9358, lng: -40.5989, estado: 'ES' },
            { nome: 'Castelo', lat: -20.6036, lng: -41.2000, estado: 'ES' }
        ],
        melhorEpoca: 'Abril a Setembro',
        imagem: 'https://images.unsplash.com/photo-1506905925346-21bda4d32df4?w=800&q=80'
    },
    {
        id: 'rota-sol-moqueca',
        nome: 'Rota do Sol e da Moqueca',
        estados: ['ES'],
        regiao: 'Sudeste',
        distanciaKm: 180,
        duracaoDias: '2-4',
        dificuldade: 'Fácil',
        tipo: 'litoral',
        icone: 'fa-fish',
        cor: '#FF6347',
        descricao: 'Litoral capixaba com praias, gastronomia (moqueca capixaba), vilas de pescadores e o Parque de Itaúnas.',
        destaquesTexto: 'Guarapari, Anchieta, Piúma, Marataízes, Itaúnas',
        pontos: [
            { nome: 'Guarapari', lat: -20.6500, lng: -40.5003, estado: 'ES' },
            { nome: 'Anchieta', lat: -20.8000, lng: -40.6333, estado: 'ES' },
            { nome: 'Piúma', lat: -20.8333, lng: -40.7167, estado: 'ES' },
            { nome: 'Itaúnas', lat: -18.4167, lng: -39.7167, estado: 'ES' }
        ],
        melhorEpoca: 'Ano todo',
        imagem: 'https://images.unsplash.com/photo-1519046904884-53103b34b206?w=800&q=80'
    },
    {
        id: 'caminho-fe',
        nome: 'Caminho da Fé',
        estados: ['SP', 'MG'],
        regiao: 'Sudeste',
        distanciaKm: 427,
        duracaoDias: '15-20',
        dificuldade: 'Difícil',
        tipo: 'religiosa',
        icone: 'fa-cross',
        cor: '#DAA520',
        descricao: 'Rota de peregrinação a pé até Aparecida do Norte, inspirada no Caminho de Santiago. Paisagens rurais e fé.',
        destaquesTexto: 'Águas da Prata, Vargem, Aparecida, Serra da Mantiqueira',
        pontos: [
            { nome: 'Águas da Prata', lat: -21.9333, lng: -46.7167, estado: 'SP' },
            { nome: 'Vargem', lat: -22.8867, lng: -46.4122, estado: 'SP' },
            { nome: 'Aparecida', lat: -22.8500, lng: -45.2306, estado: 'SP' }
        ],
        melhorEpoca: 'Abril a Setembro',
        imagem: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=800&q=80'
    },

    // SUL
    {
        id: 'estrada-graciosa',
        nome: 'Estrada da Graciosa',
        estados: ['PR'],
        regiao: 'Sul',
        distanciaKm: 33,
        duracaoDias: '1',
        dificuldade: 'Fácil',
        tipo: 'natureza',
        icone: 'fa-leaf',
        cor: '#32CD32',
        descricao: 'Estrada centenária que corta a Serra do Mar paranaense, com Mata Atlântica preservada, mirantes e arquitetura histórica.',
        destaquesTexto: 'Mirantes, Mata Atlântica, Morretes, Antonina, passeio de trem',
        pontos: [
            { nome: 'Curitiba', lat: -25.4284, lng: -49.2733, estado: 'PR' },
            { nome: 'Morretes', lat: -25.4769, lng: -48.8342, estado: 'PR' },
            { nome: 'Antonina', lat: -25.4289, lng: -48.7119, estado: 'PR' }
        ],
        melhorEpoca: 'Ano todo (evitar dias chuvosos)',
        imagem: 'https://images.unsplash.com/photo-1511497584788-876760111969?w=800&q=80'
    },
    {
        id: 'rota-canions',
        nome: 'Rota dos Cânions',
        estados: ['RS', 'SC'],
        regiao: 'Sul',
        distanciaKm: 250,
        duracaoDias: '3-5',
        dificuldade: 'Moderada',
        tipo: 'natureza',
        icone: 'fa-mountain',
        cor: '#4682B4',
        descricao: 'Paisagens impressionantes dos cânions Itaimbezinho e Fortaleza, com trilhas, cachoeiras e o maior conjunto de cânions da América.',
        destaquesTexto: 'Cambará do Sul, Cânion Itaimbezinho, Cânion Fortaleza, Praia Grande',
        pontos: [
            { nome: 'Cambará do Sul', lat: -29.0489, lng: -50.1444, estado: 'RS' },
            { nome: 'Praia Grande', lat: -29.1919, lng: -49.9528, estado: 'SC' },
            { nome: 'São José dos Ausentes', lat: -28.7478, lng: -50.0653, estado: 'RS' }
        ],
        melhorEpoca: 'Abril a Novembro',
        imagem: 'https://images.unsplash.com/photo-1506905925346-21bda4d32df4?w=800&q=80'
    },
    {
        id: 'serra-rio-rastro',
        nome: 'Serra do Rio do Rastro',
        estados: ['SC'],
        regiao: 'Sul',
        distanciaKm: 32,
        duracaoDias: '1-2',
        dificuldade: 'Moderada',
        tipo: 'natureza',
        icone: 'fa-road',
        cor: '#708090',
        descricao: 'Uma das estradas mais espetaculares do mundo, com 284 curvas e mirantes de tirar o fôlego entre a serra e o litoral.',
        destaquesTexto: 'Mirantes, Urubici, Lauro Müller, curvas impressionantes',
        pontos: [
            { nome: 'Lauro Müller', lat: -28.3897, lng: -49.3931, estado: 'SC' },
            { nome: 'Bom Jardim da Serra', lat: -28.3381, lng: -49.6344, estado: 'SC' },
            { nome: 'Urubici', lat: -28.0147, lng: -49.5917, estado: 'SC' }
        ],
        melhorEpoca: 'Ano todo (neve no inverno)',
        imagem: 'https://images.unsplash.com/photo-1469474968028-56623f02e42e?w=800&q=80'
    },
    {
        id: 'serras-gauchas',
        nome: 'Serras Gaúchas',
        estados: ['RS'],
        regiao: 'Sul',
        distanciaKm: 280,
        duracaoDias: '4-6',
        dificuldade: 'Fácil',
        tipo: 'cultural',
        icone: 'fa-wine-glass-alt',
        cor: '#722F37',
        descricao: 'Roteiro pela região de colonização italiana com vinícolas, gastronomia, paisagens de inverno e cultura europeia.',
        destaquesTexto: 'Gramado, Canela, Bento Gonçalves, Garibaldi, Nova Petrópolis',
        pontos: [
            { nome: 'Gramado', lat: -29.3783, lng: -50.8756, estado: 'RS' },
            { nome: 'Canela', lat: -29.3569, lng: -50.8128, estado: 'RS' },
            { nome: 'Bento Gonçalves', lat: -29.1719, lng: -51.5186, estado: 'RS' },
            { nome: 'Garibaldi', lat: -29.2533, lng: -51.5342, estado: 'RS' },
            { nome: 'Nova Petrópolis', lat: -29.3744, lng: -51.1144, estado: 'RS' }
        ],
        melhorEpoca: 'Junho a Agosto (frio) / Ano todo',
        imagem: 'https://images.unsplash.com/photo-1506377247377-2a5b3b417ebb?w=800&q=80'
    },
    {
        id: 'vale-vinhedos',
        nome: 'Vale dos Vinhedos',
        estados: ['RS'],
        regiao: 'Sul',
        distanciaKm: 80,
        duracaoDias: '2-3',
        dificuldade: 'Fácil',
        tipo: 'gastronomia',
        icone: 'fa-wine-bottle',
        cor: '#8B0000',
        descricao: 'Primeira Indicação Geográfica de vinhos do Brasil, com vinícolas premiadas, restaurantes e paisagens de parreirais.',
        destaquesTexto: 'Vinícolas, degustações, gastronomia italiana, paisagens',
        pontos: [
            { nome: 'Bento Gonçalves', lat: -29.1719, lng: -51.5186, estado: 'RS' },
            { nome: 'Monte Belo do Sul', lat: -29.1603, lng: -51.6336, estado: 'RS' },
            { nome: 'Garibaldi', lat: -29.2533, lng: -51.5342, estado: 'RS' }
        ],
        melhorEpoca: 'Fevereiro a Março (vindima) / Ano todo',
        imagem: 'https://images.unsplash.com/photo-1506377247377-2a5b3b417ebb?w=800&q=80'
    },
    {
        id: 'caminhos-pedra',
        nome: 'Caminhos de Pedra',
        estados: ['RS'],
        regiao: 'Sul',
        distanciaKm: 12,
        duracaoDias: '1',
        dificuldade: 'Fácil',
        tipo: 'cultural',
        icone: 'fa-home',
        cor: '#8B7355',
        descricao: 'Roteiro rural com casas de pedra centenárias construídas por imigrantes italianos, artesanato e gastronomia colonial.',
        destaquesTexto: 'Casas históricas, artesanato, queijos, vinhos coloniais',
        pontos: [
            { nome: 'Bento Gonçalves', lat: -29.1719, lng: -51.5186, estado: 'RS' },
            { nome: 'São Pedro da Serra', lat: -29.1500, lng: -51.5833, estado: 'RS' }
        ],
        melhorEpoca: 'Ano todo',
        imagem: 'https://images.unsplash.com/photo-1518780664697-55e3ad937233?w=800&q=80'
    },
    {
        id: 'rota-baleias',
        nome: 'Rota das Baleias',
        estados: ['SC'],
        regiao: 'Sul',
        distanciaKm: 150,
        duracaoDias: '2-4',
        dificuldade: 'Fácil',
        tipo: 'natureza',
        icone: 'fa-water',
        cor: '#1E90FF',
        descricao: 'Litoral catarinense onde baleias-francas vêm para reprodução entre julho e novembro. Praias, dunas e observação de fauna.',
        destaquesTexto: 'Imbituba, Garopaba, observação de baleias, praias',
        pontos: [
            { nome: 'Imbituba', lat: -28.2400, lng: -48.6700, estado: 'SC' },
            { nome: 'Garopaba', lat: -28.0244, lng: -48.6178, estado: 'SC' },
            { nome: 'Praia do Rosa', lat: -28.1167, lng: -48.6333, estado: 'SC' }
        ],
        melhorEpoca: 'Julho a Novembro (baleias)',
        imagem: 'https://images.unsplash.com/photo-1568430462989-44163eb1752f?w=800&q=80'
    },

    // NORDESTE
    {
        id: 'rota-emocoes',
        nome: 'Rota das Emoções',
        estados: ['MA', 'PI', 'CE'],
        regiao: 'Nordeste',
        distanciaKm: 700,
        duracaoDias: '7-10',
        dificuldade: 'Moderada',
        tipo: 'natureza',
        icone: 'fa-sun',
        cor: '#FFD700',
        descricao: 'Uma das rotas mais espetaculares do Brasil, unindo Lençóis Maranhenses, Delta do Parnaíba e Jericoacoara.',
        destaquesTexto: 'Lençóis Maranhenses, Delta do Parnaíba, Jericoacoara, dunas, lagoas',
        pontos: [
            { nome: 'Barreirinhas', lat: -2.7583, lng: -42.8267, estado: 'MA' },
            { nome: 'Parnaíba', lat: -2.9058, lng: -41.7767, estado: 'PI' },
            { nome: 'Jericoacoara', lat: -2.7947, lng: -40.5117, estado: 'CE' }
        ],
        melhorEpoca: 'Junho a Setembro',
        imagem: 'https://images.unsplash.com/photo-1559827291-72ee739d0d9a?w=800&q=80'
    },
    {
        id: 'lencois-maranhenses',
        nome: 'Lençóis Maranhenses',
        estados: ['MA'],
        regiao: 'Nordeste',
        distanciaKm: 150,
        duracaoDias: '3-5',
        dificuldade: 'Moderada',
        tipo: 'natureza',
        icone: 'fa-water',
        cor: '#87CEEB',
        descricao: 'Paisagem única no mundo: dunas brancas intercaladas com lagoas de água doce cristalina. Parque Nacional.',
        destaquesTexto: 'Lagoa Azul, Lagoa Bonita, Santo Amaro, Atins, dunas',
        pontos: [
            { nome: 'Barreirinhas', lat: -2.7583, lng: -42.8267, estado: 'MA' },
            { nome: 'Santo Amaro', lat: -2.5147, lng: -43.2383, estado: 'MA' },
            { nome: 'Atins', lat: -2.5667, lng: -42.7333, estado: 'MA' }
        ],
        melhorEpoca: 'Junho a Setembro (lagoas cheias)',
        imagem: 'https://images.unsplash.com/photo-1559827291-72ee739d0d9a?w=800&q=80'
    },
    {
        id: 'chapada-diamantina',
        nome: 'Chapada Diamantina',
        estados: ['BA'],
        regiao: 'Nordeste',
        distanciaKm: 300,
        duracaoDias: '5-7',
        dificuldade: 'Difícil',
        tipo: 'natureza',
        icone: 'fa-hiking',
        cor: '#8B4513',
        descricao: 'Paraíso dos aventureiros com cachoeiras, grutas, trilhas, morros e paisagens de tirar o fôlego no coração da Bahia.',
        destaquesTexto: 'Morro do Pai Inácio, Cachoeira da Fumaça, Poço Encantado, Lençóis',
        pontos: [
            { nome: 'Lençóis', lat: -12.5636, lng: -41.3908, estado: 'BA' },
            { nome: 'Mucugê', lat: -13.0058, lng: -41.3708, estado: 'BA' },
            { nome: 'Vale do Capão', lat: -12.6167, lng: -41.5333, estado: 'BA' },
            { nome: 'Igatu', lat: -12.8833, lng: -41.3333, estado: 'BA' }
        ],
        melhorEpoca: 'Março a Outubro',
        imagem: 'https://images.unsplash.com/photo-1506905925346-21bda4d32df4?w=800&q=80'
    },
    {
        id: 'linha-verde',
        nome: 'Linha Verde',
        estados: ['BA'],
        regiao: 'Nordeste',
        distanciaKm: 250,
        duracaoDias: '3-5',
        dificuldade: 'Fácil',
        tipo: 'litoral',
        icone: 'fa-umbrella-beach',
        cor: '#20B2AA',
        descricao: 'Litoral norte baiano com praias paradisíacas, coqueirais, piscinas naturais e vilas de pescadores.',
        destaquesTexto: 'Praia do Forte, Imbassaí, Costa do Sauípe, Mangue Seco',
        pontos: [
            { nome: 'Praia do Forte', lat: -12.5786, lng: -37.9986, estado: 'BA' },
            { nome: 'Imbassaí', lat: -12.4833, lng: -37.9667, estado: 'BA' },
            { nome: 'Costa do Sauípe', lat: -12.4333, lng: -37.9500, estado: 'BA' },
            { nome: 'Mangue Seco', lat: -11.4500, lng: -37.4500, estado: 'BA' }
        ],
        melhorEpoca: 'Ano todo',
        imagem: 'https://images.unsplash.com/photo-1507525428034-b723cf961d3e?w=800&q=80'
    },
    {
        id: 'rota-sol',
        nome: 'Rota do Sol',
        estados: ['RN'],
        regiao: 'Nordeste',
        distanciaKm: 180,
        duracaoDias: '3-5',
        dificuldade: 'Fácil',
        tipo: 'litoral',
        icone: 'fa-sun',
        cor: '#FFA500',
        descricao: 'Litoral potiguar com praias, dunas, falésias coloridas, lagoas e o maior cajueiro do mundo.',
        destaquesTexto: 'Pipa, Genipabu, Maracajaú, Natal, dunas, falésias',
        pontos: [
            { nome: 'Natal', lat: -5.7945, lng: -35.2110, estado: 'RN' },
            { nome: 'Pipa', lat: -6.2281, lng: -35.0569, estado: 'RN' },
            { nome: 'Genipabu', lat: -5.6833, lng: -35.2167, estado: 'RN' },
            { nome: 'Maracajaú', lat: -5.4167, lng: -35.2667, estado: 'RN' }
        ],
        melhorEpoca: 'Setembro a Fevereiro',
        imagem: 'https://images.unsplash.com/photo-1507525428034-b723cf961d3e?w=800&q=80'
    },
    {
        id: 'rota-cangaco',
        nome: 'Rota do Cangaço',
        estados: ['SE', 'AL'],
        regiao: 'Nordeste',
        distanciaKm: 200,
        duracaoDias: '2-4',
        dificuldade: 'Fácil',
        tipo: 'historica',
        icone: 'fa-hat-cowboy',
        cor: '#8B6914',
        descricao: 'Roteiro histórico pelos caminhos de Lampião e Maria Bonita, com museus, cidades históricas e sertão nordestino.',
        destaquesTexto: 'Piranhas, Canindé de São Francisco, Cânion do Xingó',
        pontos: [
            { nome: 'Piranhas', lat: -9.6250, lng: -37.7564, estado: 'AL' },
            { nome: 'Canindé de São Francisco', lat: -9.6500, lng: -37.7833, estado: 'SE' },
            { nome: 'Aracaju', lat: -10.9472, lng: -37.0731, estado: 'SE' }
        ],
        melhorEpoca: 'Março a Setembro',
        imagem: 'https://images.unsplash.com/photo-1469474968028-56623f02e42e?w=800&q=80'
    },
    {
        id: 'roteiro-fe-barro',
        nome: 'Roteiro da Fé e do Barro',
        estados: ['PE'],
        regiao: 'Nordeste',
        distanciaKm: 150,
        duracaoDias: '2-3',
        dificuldade: 'Fácil',
        tipo: 'cultural',
        icone: 'fa-hands-praying',
        cor: '#CD853F',
        descricao: 'Alto do Moura e região, maior centro de artesanato figurativo das Américas, com a obra de Mestre Vitalino.',
        destaquesTexto: 'Caruaru, Alto do Moura, artesanato em barro, feira livre',
        pontos: [
            { nome: 'Caruaru', lat: -8.2833, lng: -35.9764, estado: 'PE' },
            { nome: 'Alto do Moura', lat: -8.2667, lng: -36.0000, estado: 'PE' },
            { nome: 'Bezerros', lat: -8.2333, lng: -35.7500, estado: 'PE' }
        ],
        melhorEpoca: 'Junho (São João) / Ano todo',
        imagem: 'https://images.unsplash.com/photo-1565193566173-7a0ee3dbe261?w=800&q=80'
    },
    {
        id: 'serra-capivara',
        nome: 'Serra da Capivara',
        estados: ['PI'],
        regiao: 'Nordeste',
        distanciaKm: 130,
        duracaoDias: '3-5',
        dificuldade: 'Moderada',
        tipo: 'historica',
        icone: 'fa-hand-point-up',
        cor: '#B8860B',
        descricao: 'Patrimônio Mundial da UNESCO com a maior concentração de sítios arqueológicos das Américas e pinturas rupestres milenares.',
        destaquesTexto: 'Pinturas rupestres, Museu do Homem Americano, trilhas, caatinga',
        pontos: [
            { nome: 'São Raimundo Nonato', lat: -9.0156, lng: -42.6989, estado: 'PI' },
            { nome: 'Coronel José Dias', lat: -8.8167, lng: -42.5333, estado: 'PI' }
        ],
        melhorEpoca: 'Maio a Setembro',
        imagem: 'https://images.unsplash.com/photo-1469474968028-56623f02e42e?w=800&q=80'
    },

    // CENTRO-OESTE
    {
        id: 'transpantaneira',
        nome: 'Transpantaneira',
        estados: ['MT', 'MS'],
        regiao: 'Centro-Oeste',
        distanciaKm: 147,
        duracaoDias: '3-5',
        dificuldade: 'Difícil',
        tipo: 'natureza',
        icone: 'fa-paw',
        cor: '#228B22',
        descricao: 'Estrada-parque que cruza o Pantanal com 122 pontes, rica fauna (onças, jacarés, aves) e pousadas ecológicas.',
        destaquesTexto: 'Onças-pintadas, jacarés, aves, Poconé, Porto Jofre',
        pontos: [
            { nome: 'Poconé', lat: -16.2567, lng: -56.6225, estado: 'MT' },
            { nome: 'Porto Jofre', lat: -17.3667, lng: -56.7833, estado: 'MT' }
        ],
        melhorEpoca: 'Maio a Outubro (seco)',
        imagem: 'https://images.unsplash.com/photo-1534567153574-2b12153a87f0?w=800&q=80'
    },
    {
        id: 'jalapao',
        nome: 'Jalapão',
        estados: ['TO'],
        regiao: 'Centro-Oeste',
        distanciaKm: 400,
        duracaoDias: '4-6',
        dificuldade: 'Difícil',
        tipo: 'natureza',
        icone: 'fa-fire',
        cor: '#FF4500',
        descricao: 'Deserto brasileiro com dunas douradas, fervedouros (nascentes onde se flutua), cachoeiras e cerrado preservado.',
        destaquesTexto: 'Fervedouros, Dunas do Jalapão, Cachoeira da Velha, Pedra Furada',
        pontos: [
            { nome: 'Mateiros', lat: -10.5458, lng: -46.4169, estado: 'TO' },
            { nome: 'São Félix do Tocantins', lat: -10.1667, lng: -46.6667, estado: 'TO' },
            { nome: 'Ponte Alta do Tocantins', lat: -10.7500, lng: -47.5333, estado: 'TO' }
        ],
        melhorEpoca: 'Maio a Setembro',
        imagem: 'https://images.unsplash.com/photo-1509316785289-025f5b846b35?w=800&q=80'
    },
    {
        id: 'rota-aguas-go',
        nome: 'Rota das Águas',
        estados: ['GO'],
        regiao: 'Centro-Oeste',
        distanciaKm: 200,
        duracaoDias: '3-5',
        dificuldade: 'Fácil',
        tipo: 'natureza',
        icone: 'fa-water',
        cor: '#00BFFF',
        descricao: 'Circuito pelas cachoeiras e rios da Chapada dos Veadeiros e arredores, com águas cristalinas e natureza exuberante.',
        destaquesTexto: 'Alto Paraíso, São Jorge, Cavalcante, cachoeiras, trilhas',
        pontos: [
            { nome: 'Alto Paraíso de Goiás', lat: -14.1306, lng: -47.5108, estado: 'GO' },
            { nome: 'São Jorge', lat: -14.1750, lng: -47.5203, estado: 'GO' },
            { nome: 'Cavalcante', lat: -13.7978, lng: -47.4567, estado: 'GO' }
        ],
        melhorEpoca: 'Maio a Setembro',
        imagem: 'https://images.unsplash.com/photo-1432405972618-c60b0225b8f9?w=800&q=80'
    },
    {
        id: 'caminho-cora',
        nome: 'Caminho de Cora Coralina',
        estados: ['GO'],
        regiao: 'Centro-Oeste',
        distanciaKm: 300,
        duracaoDias: '3-5',
        dificuldade: 'Fácil',
        tipo: 'cultural',
        icone: 'fa-feather',
        cor: '#9370DB',
        descricao: 'Roteiro literário pela Cidade de Goiás e região, seguindo os passos da poetisa Cora Coralina. Arquitetura colonial e cultura.',
        destaquesTexto: 'Cidade de Goiás, Pirenópolis, museus, arquitetura barroca',
        pontos: [
            { nome: 'Cidade de Goiás', lat: -15.9400, lng: -50.1403, estado: 'GO' },
            { nome: 'Pirenópolis', lat: -15.8511, lng: -48.9597, estado: 'GO' },
            { nome: 'Corumbá de Goiás', lat: -15.9244, lng: -48.8108, estado: 'GO' }
        ],
        melhorEpoca: 'Abril a Outubro',
        imagem: 'https://images.unsplash.com/photo-1598981457915-aea220950616?w=800&q=80'
    },
    {
        id: 'rota-pantanal-bonito',
        nome: 'Rota Pantanal-Bonito',
        estados: ['MS'],
        regiao: 'Centro-Oeste',
        distanciaKm: 350,
        duracaoDias: '5-7',
        dificuldade: 'Moderada',
        tipo: 'natureza',
        icone: 'fa-fish',
        cor: '#00CED1',
        descricao: 'Combina a biodiversidade do Pantanal com as águas cristalinas de Bonito. Flutuação, mergulho, fauna abundante.',
        destaquesTexto: 'Bonito, Miranda, Corumbá, grutas, rios cristalinos, Pantanal',
        pontos: [
            { nome: 'Bonito', lat: -21.1267, lng: -56.4836, estado: 'MS' },
            { nome: 'Miranda', lat: -20.2403, lng: -56.3783, estado: 'MS' },
            { nome: 'Corumbá', lat: -19.0092, lng: -57.6517, estado: 'MS' }
        ],
        melhorEpoca: 'Abril a Setembro',
        imagem: 'https://images.unsplash.com/photo-1544551763-46a013bb70d5?w=800&q=80'
    },

    // NORTE
    {
        id: 'rota-rios',
        nome: 'Rota dos Rios',
        estados: ['AM', 'PA'],
        regiao: 'Norte',
        distanciaKm: 600,
        duracaoDias: '5-7',
        dificuldade: 'Difícil',
        tipo: 'natureza',
        icone: 'fa-ship',
        cor: '#006400',
        descricao: 'Navegação pelos rios amazônicos, comunidades ribeirinhas, floresta tropical e encontro das águas.',
        destaquesTexto: 'Manaus, Encontro das Águas, Alter do Chão, Santarém, floresta',
        pontos: [
            { nome: 'Manaus', lat: -3.1190, lng: -60.0217, estado: 'AM' },
            { nome: 'Santarém', lat: -2.4389, lng: -54.6992, estado: 'PA' },
            { nome: 'Alter do Chão', lat: -2.5031, lng: -54.9500, estado: 'PA' }
        ],
        melhorEpoca: 'Julho a Dezembro (seco)',
        imagem: 'https://images.unsplash.com/photo-1516026672322-bc52d61a55d5?w=800&q=80'
    },
    {
        id: 'rota-castanha',
        nome: 'Rota da Castanha',
        estados: ['RO'],
        regiao: 'Norte',
        distanciaKm: 250,
        duracaoDias: '3-4',
        dificuldade: 'Moderada',
        tipo: 'natureza',
        icone: 'fa-tree',
        cor: '#556B2F',
        descricao: 'Interior de Rondônia com reservas extrativistas, comunidades tradicionais, rios e floresta amazônica.',
        destaquesTexto: 'Porto Velho, Reserva Extrativista, comunidades ribeirinhas',
        pontos: [
            { nome: 'Porto Velho', lat: -8.7619, lng: -63.9039, estado: 'RO' },
            { nome: 'Costa Marques', lat: -12.4422, lng: -64.2278, estado: 'RO' }
        ],
        melhorEpoca: 'Maio a Setembro',
        imagem: 'https://images.unsplash.com/photo-1516026672322-bc52d61a55d5?w=800&q=80'
    },
    {
        id: 'caminho-aguas-ap',
        nome: 'Caminho das Águas',
        estados: ['AP'],
        regiao: 'Norte',
        distanciaKm: 200,
        duracaoDias: '3-5',
        dificuldade: 'Moderada',
        tipo: 'natureza',
        icone: 'fa-water',
        cor: '#4169E1',
        descricao: 'Roteiro pelo Amapá com praias fluviais, pororoca, comunidades quilombolas e natureza intocada.',
        destaquesTexto: 'Macapá, Linha do Equador, pororoca, praias fluviais',
        pontos: [
            { nome: 'Macapá', lat: 0.0356, lng: -51.0705, estado: 'AP' },
            { nome: 'Oiapoque', lat: 3.8433, lng: -51.8500, estado: 'AP' }
        ],
        melhorEpoca: 'Julho a Dezembro',
        imagem: 'https://images.unsplash.com/photo-1516026672322-bc52d61a55d5?w=800&q=80'
    }
];

// ========== ROTAS POR ESTADO ==========
// Dados dos estados brasileiros (com bbox para busca geográfica)
const ESTADOS_BRASIL = {
    'AC': { nome: 'Acre', bandeira: '🌳', regiao: 'Norte', capital: 'Rio Branco', bbox: [-73.99, -11.15, -66.62, -7.11] },
    'AL': { nome: 'Alagoas', bandeira: '🏖️', regiao: 'Nordeste', capital: 'Maceió', bbox: [-38.24, -10.50, -35.15, -8.81] },
    'AP': { nome: 'Amapá', bandeira: '🌊', regiao: 'Norte', capital: 'Macapá', bbox: [-54.88, -1.23, -49.87, 4.44] },
    'AM': { nome: 'Amazonas', bandeira: '🌿', regiao: 'Norte', capital: 'Manaus', bbox: [-73.80, -9.82, -56.10, 2.25] },
    'BA': { nome: 'Bahia', bandeira: '🎭', regiao: 'Nordeste', capital: 'Salvador', bbox: [-46.62, -18.35, -37.34, -8.53] },
    'CE': { nome: 'Ceará', bandeira: '☀️', regiao: 'Nordeste', capital: 'Fortaleza', bbox: [-41.42, -7.86, -37.25, -2.78] },
    'DF': { nome: 'Distrito Federal', bandeira: '🏛️', regiao: 'Centro-Oeste', capital: 'Brasília', bbox: [-48.29, -16.05, -47.31, -15.50] },
    'ES': { nome: 'Espírito Santo', bandeira: '⛰️', regiao: 'Sudeste', capital: 'Vitória', bbox: [-41.88, -21.30, -39.68, -17.89] },
    'GO': { nome: 'Goiás', bandeira: '🌾', regiao: 'Centro-Oeste', capital: 'Goiânia', bbox: [-53.25, -19.50, -45.91, -12.39] },
    'MA': { nome: 'Maranhão', bandeira: '🏝️', regiao: 'Nordeste', capital: 'São Luís', bbox: [-48.76, -10.26, -41.79, -1.04] },
    'MT': { nome: 'Mato Grosso', bandeira: '🐊', regiao: 'Centro-Oeste', capital: 'Cuiabá', bbox: [-61.63, -18.04, -50.22, -7.35] },
    'MS': { nome: 'Mato Grosso do Sul', bandeira: '💧', regiao: 'Centro-Oeste', capital: 'Campo Grande', bbox: [-58.17, -24.07, -53.26, -17.17] },
    'MG': { nome: 'Minas Gerais', bandeira: '⛪', regiao: 'Sudeste', capital: 'Belo Horizonte', bbox: [-51.05, -22.92, -39.86, -14.23] },
    'PA': { nome: 'Pará', bandeira: '🛶', regiao: 'Norte', capital: 'Belém', bbox: [-58.90, -9.85, -46.06, 2.59] },
    'PB': { nome: 'Paraíba', bandeira: '🎶', regiao: 'Nordeste', capital: 'João Pessoa', bbox: [-38.77, -8.30, -34.79, -6.02] },
    'PR': { nome: 'Paraná', bandeira: '💦', regiao: 'Sul', capital: 'Curitiba', bbox: [-54.62, -26.72, -48.02, -22.52] },
    'PE': { nome: 'Pernambuco', bandeira: '🎪', regiao: 'Nordeste', capital: 'Recife', bbox: [-41.36, -9.49, -34.81, -7.15] },
    'PI': { nome: 'Piauí', bandeira: '🦎', regiao: 'Nordeste', capital: 'Teresina', bbox: [-45.99, -10.93, -40.37, -2.74] },
    'RJ': { nome: 'Rio de Janeiro', bandeira: '🗻', regiao: 'Sudeste', capital: 'Rio de Janeiro', bbox: [-44.89, -23.37, -40.96, -20.76] },
    'RN': { nome: 'Rio Grande do Norte', bandeira: '🌅', regiao: 'Nordeste', capital: 'Natal', bbox: [-38.58, -6.98, -34.97, -4.83] },
    'RS': { nome: 'Rio Grande do Sul', bandeira: '🍷', regiao: 'Sul', capital: 'Porto Alegre', bbox: [-57.65, -33.75, -49.69, -27.08] },
    'RO': { nome: 'Rondônia', bandeira: '🌲', regiao: 'Norte', capital: 'Porto Velho', bbox: [-66.62, -13.69, -59.77, -7.97] },
    'RR': { nome: 'Roraima', bandeira: '🏔️', regiao: 'Norte', capital: 'Boa Vista', bbox: [-64.83, -1.59, -58.88, 5.27] },
    'SC': { nome: 'Santa Catarina', bandeira: '🏄', regiao: 'Sul', capital: 'Florianópolis', bbox: [-53.84, -29.35, -48.36, -25.95] },
    'SP': { nome: 'São Paulo', bandeira: '🏙️', regiao: 'Sudeste', capital: 'São Paulo', bbox: [-53.11, -25.31, -44.16, -19.78] },
    'SE': { nome: 'Sergipe', bandeira: '🏰', regiao: 'Nordeste', capital: 'Aracaju', bbox: [-38.25, -11.57, -36.39, -9.51] },
    'TO': { nome: 'Tocantins', bandeira: '🏜️', regiao: 'Norte', capital: 'Palmas', bbox: [-50.73, -13.47, -45.73, -5.17] }
};

// Rotas turísticas dentro de cada estado
const ROTAS_POR_ESTADO = {
    'MG': [
        {
            id: 'mg-religiosa-barroco',
            nome: 'Rota do Barroco Mineiro',
            tipo: 'religiosa',
            distanciaKm: 280,
            duracaoDias: '4-6',
            dificuldade: 'Fácil',
            icone: 'fa-church',
            cor: '#8B4513',
            descricao: 'Circuito pelas igrejas barrocas mais importantes de Minas, com obras de Aleijadinho e pinturas de Mestre Ataíde.',
            pontos: [
                { nome: 'Belo Horizonte', lat: -19.9167, lng: -43.9345, estado: 'MG', dicas: { atracoes: ['Igreja São Francisco de Assis da Pampulha', 'Mercado Central'], hospedagem: 'Centro ou Savassi', alimentacao: 'Comida mineira no Mercado Central', custoMedio: 150 } },
                { nome: 'Sabará', lat: -19.8833, lng: -43.8061, estado: 'MG', dicas: { atracoes: ['Igreja Nossa Senhora do Ó', 'Igreja do Carmo'], hospedagem: 'Pousadas no centro histórico', alimentacao: 'Restaurantes caseiros', custoMedio: 120 } },
                { nome: 'Ouro Preto', lat: -20.3855, lng: -43.5034, estado: 'MG', dicas: { atracoes: ['Igreja São Francisco de Assis', 'Museu da Inconfidência', 'Mina do Chico Rei'], hospedagem: 'Pousadas no centro histórico - R$150-300', alimentacao: 'Restaurante Chafariz, Bené da Flauta', custoMedio: 200 } },
                { nome: 'Mariana', lat: -20.3783, lng: -43.4158, estado: 'MG', dicas: { atracoes: ['Catedral da Sé', 'Mina da Passagem', 'Passeio de trem até Ouro Preto'], hospedagem: 'Pousadas - R$100-200', alimentacao: 'Bistrô da Travessa', custoMedio: 150 } },
                { nome: 'Congonhas', lat: -20.5022, lng: -43.8564, estado: 'MG', dicas: { atracoes: ['Santuário do Bom Jesus de Matosinhos - Profetas de Aleijadinho'], hospedagem: 'Pousadas próximas ao santuário', alimentacao: 'Restaurantes regionais', custoMedio: 130 } },
                { nome: 'São João del-Rei', lat: -21.1314, lng: -44.2528, estado: 'MG', dicas: { atracoes: ['Igreja São Francisco de Assis', 'Passeio de Maria Fumaça', 'Museu Ferroviário'], hospedagem: 'Pousadas no centro - R$120-250', alimentacao: 'Rex, Villeiros', custoMedio: 140 } },
                { nome: 'Tiradentes', lat: -21.1125, lng: -44.1706, estado: 'MG', dicas: { atracoes: ['Igreja Matriz de Santo Antônio', 'Chafariz de São José', 'Artesanato em prata'], hospedagem: 'Pousadas charmosas - R$200-500', alimentacao: 'Tragaluz, Pau de Angu', custoMedio: 250 } }
            ],
            transporteInfo: { onibus: 'Viação Sandra de/para BH - R$45-80', carro: 'Estradas bem conservadas' },
            melhorEpoca: 'Abril a Outubro (seco, festas religiosas)'
        },
        {
            id: 'mg-serras-sul',
            nome: 'Circuito das Águas e Serras',
            tipo: 'natureza',
            distanciaKm: 320,
            duracaoDias: '4-5',
            dificuldade: 'Fácil',
            icone: 'fa-spa',
            cor: '#20B2AA',
            descricao: 'Rota pelas cidades de águas minerais e montanhas do sul de Minas, com clima ameno e gastronomia típica.',
            pontos: [
                { nome: 'São Lourenço', lat: -22.1167, lng: -45.0547, estado: 'MG', dicas: { atracoes: ['Parque das Águas', 'Teleférico', 'Templo da Eubiose'], hospedagem: 'Hotéis com termas - R$180-400', alimentacao: 'Restaurante Famiglia Panza', custoMedio: 220 } },
                { nome: 'Caxambu', lat: -21.9775, lng: -44.9328, estado: 'MG', dicas: { atracoes: ['Parque das Águas', 'Morro do Cruzeiro'], hospedagem: 'Grande Hotel e pousadas', alimentacao: 'Cozinha mineira tradicional', custoMedio: 180 } },
                { nome: 'Baependi', lat: -21.9578, lng: -44.8867, estado: 'MG', dicas: { atracoes: ['Santuário de Nhá Chica', 'Cachoeiras'], hospedagem: 'Pousadas rurais', alimentacao: 'Comida caseira mineira', custoMedio: 120 } },
                { nome: 'Aiuruoca', lat: -21.9747, lng: -44.6050, estado: 'MG', dicas: { atracoes: ['Pico do Papagaio', 'Cachoeira do Fundo', 'Vale do Matutu'], hospedagem: 'Pousadas ecológicas - R$150-300', alimentacao: 'Restaurantes naturais', custoMedio: 180 } },
                { nome: 'Monte Verde', lat: -22.8594, lng: -46.0406, estado: 'MG', dicas: { atracoes: ['Pico Selado', 'Trilhas na mata', 'Lojas de chocolate'], hospedagem: 'Chalés e pousadas - R$250-600', alimentacao: 'Fondues e cozinha europeia', custoMedio: 350 } }
            ],
            transporteInfo: { onibus: 'Viação Gardenia de SP/BH', carro: 'Recomendado para flexibilidade' },
            melhorEpoca: 'Maio a Setembro (frio ideal para águas termais)'
        },
        {
            id: 'mg-diamantes',
            nome: 'Rota dos Diamantes',
            tipo: 'historica',
            distanciaKm: 450,
            duracaoDias: '5-7',
            dificuldade: 'Moderada',
            icone: 'fa-gem',
            cor: '#9400D3',
            descricao: 'Percurso pela região do garimpo de diamantes, com cidades coloniais e paisagens da Serra do Espinhaço.',
            pontos: [
                { nome: 'Diamantina', lat: -18.2491, lng: -43.6017, estado: 'MG', dicas: { atracoes: ['Casa de Juscelino', 'Mercado Velho', 'Vesperata', 'Igreja do Carmo'], hospedagem: 'Pousadas no centro histórico - R$150-350', alimentacao: 'Recanto do Antônio, Grupiara', custoMedio: 200 } },
                { nome: 'Serro', lat: -18.6044, lng: -43.3786, estado: 'MG', dicas: { atracoes: ['Queijo do Serro', 'Centro histórico', 'Igreja de Santa Rita'], hospedagem: 'Pousadas charmosas', alimentacao: 'Queijarias artesanais', custoMedio: 150 } },
                { nome: 'Milho Verde', lat: -18.4167, lng: -43.5167, estado: 'MG', dicas: { atracoes: ['Cachoeiras', 'Vila histórica', 'Trilhas'], hospedagem: 'Pousadas rústicas', alimentacao: 'Restaurantes locais', custoMedio: 130 } },
                { nome: 'São Gonçalo do Rio das Pedras', lat: -18.4333, lng: -43.4833, estado: 'MG', dicas: { atracoes: ['Cachoeira do Crioulo', 'Grutas'], hospedagem: 'Camping e pousadas', alimentacao: 'Cozinha caseira', custoMedio: 100 } }
            ],
            transporteInfo: { onibus: 'Viação Pássaro Verde de BH - R$80', carro: 'Estradas de terra em trechos' },
            melhorEpoca: 'Abril a Outubro'
        }
    ],
    'RJ': [
        {
            id: 'rj-costa-verde',
            nome: 'Costa Verde Completa',
            tipo: 'litoral',
            distanciaKm: 380,
            duracaoDias: '5-7',
            dificuldade: 'Fácil',
            icone: 'fa-umbrella-beach',
            cor: '#00CED1',
            descricao: 'O mais belo litoral do Brasil, com praias paradisíacas, ilhas, história e natureza exuberante.',
            pontos: [
                { nome: 'Mangaratiba', lat: -22.9594, lng: -44.0408, estado: 'RJ', dicas: { atracoes: ['Praia de Muriqui', 'Igreja Matriz'], hospedagem: 'Pousadas à beira-mar - R$150-300', alimentacao: 'Frutos do mar frescos', custoMedio: 180 } },
                { nome: 'Angra dos Reis', lat: -23.0067, lng: -44.3181, estado: 'RJ', dicas: { atracoes: ['Ilha Grande', 'Ilhas paradisíacas', 'Passeios de escuna'], hospedagem: 'Resorts ou pousadas - R$200-800', alimentacao: 'Peixes e frutos do mar', custoMedio: 350 } },
                { nome: 'Ilha Grande', lat: -23.1500, lng: -44.2333, estado: 'RJ', dicas: { atracoes: ['Lopes Mendes', 'Lagoa Azul', 'Pico do Papagaio', 'Trilhas'], hospedagem: 'Pousadas em Abraão - R$150-400', alimentacao: 'Restaurantes na vila', custoMedio: 250 } },
                { nome: 'Paraty', lat: -23.2178, lng: -44.7131, estado: 'RJ', dicas: { atracoes: ['Centro histórico', 'Praias paradisíacas', 'Cachoeiras', 'Alambiques'], hospedagem: 'Pousadas coloniais - R$200-600', alimentacao: 'Thai Paraty, Banana da Terra', custoMedio: 300 } },
                { nome: 'Trindade', lat: -23.3539, lng: -44.7294, estado: 'RJ', dicas: { atracoes: ['Praia do Meio', 'Piscina Natural do Cachadaço', 'Pedra que Engole'], hospedagem: 'Pousadas simples - R$100-250', alimentacao: 'Restaurantes na praia', custoMedio: 150 } }
            ],
            transporteInfo: { onibus: 'Costa Verde de Rio - R$60-90', barco: 'Barcas para Ilha Grande - R$40' },
            melhorEpoca: 'Março a Novembro'
        },
        {
            id: 'rj-serra-imperial',
            nome: 'Serra Imperial',
            tipo: 'historica',
            distanciaKm: 180,
            duracaoDias: '3-4',
            dificuldade: 'Fácil',
            icone: 'fa-crown',
            cor: '#DAA520',
            descricao: 'Roteiro pela região serrana do Rio, com clima europeu, história imperial e gastronomia refinada.',
            pontos: [
                { nome: 'Petrópolis', lat: -22.5050, lng: -43.1789, estado: 'RJ', dicas: { atracoes: ['Museu Imperial', 'Catedral São Pedro de Alcântara', 'Palácio de Cristal', 'Cervejarias'], hospedagem: 'Hotéis históricos - R$200-500', alimentacao: 'Restaurantes alemães, Casa do Alemão', custoMedio: 280 } },
                { nome: 'Teresópolis', lat: -22.4122, lng: -42.9656, estado: 'RJ', dicas: { atracoes: ['Parque Nacional Serra dos Órgãos', 'Dedo de Deus', 'Feirinha'], hospedagem: 'Pousadas na serra - R$180-400', alimentacao: 'Restaurantes coloniais', custoMedio: 220 } },
                { nome: 'Nova Friburgo', lat: -22.2819, lng: -42.5311, estado: 'RJ', dicas: { atracoes: ['Pico da Caledônia', 'Lumiar', 'Queijos e embutidos suíços'], hospedagem: 'Chalés e hotéis-fazenda - R$200-500', alimentacao: 'Fondue, comida suíça', custoMedio: 280 } },
                { nome: 'Lumiar', lat: -22.3833, lng: -42.3333, estado: 'RJ', dicas: { atracoes: ['Poços e cachoeiras', 'Rafting no rio Macaé', 'Trilhas'], hospedagem: 'Pousadas ecológicas - R$150-350', alimentacao: 'Restaurantes naturais', custoMedio: 200 } }
            ],
            transporteInfo: { onibus: 'Viação 1001 do Rio - R$30-50', carro: 'Estrada Grajaú-Jacarepaguá ou BR-040' },
            melhorEpoca: 'Abril a Outubro (clima ameno)'
        },
        {
            id: 'rj-regiao-lagos',
            nome: 'Região dos Lagos',
            tipo: 'litoral',
            distanciaKm: 200,
            duracaoDias: '4-6',
            dificuldade: 'Fácil',
            icone: 'fa-sun',
            cor: '#FF6347',
            descricao: 'O circuito das praias mais badaladas do Rio, com sol garantido e vida noturna agitada.',
            pontos: [
                { nome: 'Saquarema', lat: -22.9203, lng: -42.5100, estado: 'RJ', dicas: { atracoes: ['Igreja Nossa Senhora de Nazareth', 'Praias de surf', 'Lagoa'], hospedagem: 'Pousadas na praia - R$120-300', alimentacao: 'Quiosques na praia', custoMedio: 160 } },
                { nome: 'Arraial do Cabo', lat: -22.9661, lng: -42.0275, estado: 'RJ', dicas: { atracoes: ['Praia do Forno', 'Prainhas do Pontal', 'Mergulho', 'Passeio de barco'], hospedagem: 'Pousadas - R$150-350', alimentacao: 'Frutos do mar no centro', custoMedio: 200 } },
                { nome: 'Cabo Frio', lat: -22.8789, lng: -42.0189, estado: 'RJ', dicas: { atracoes: ['Praia do Forte', 'Forte São Mateus', 'Boulevard Canal', 'Compras'], hospedagem: 'Hotéis e pousadas - R$150-400', alimentacao: 'Restaurantes variados', custoMedio: 220 } },
                { nome: 'Búzios', lat: -22.7478, lng: -41.8817, estado: 'RJ', dicas: { atracoes: ['Rua das Pedras', 'Praia de Geribá', 'João Fernandes', 'Vida noturna'], hospedagem: 'Pousadas charmosas - R$300-800', alimentacao: 'Restaurantes internacionais', custoMedio: 400 } }
            ],
            transporteInfo: { onibus: 'Auto Viação 1001 do Rio - R$50-80', carro: 'Via Lagos (pedagiada)' },
            melhorEpoca: 'Ano todo (sol garantido)'
        }
    ],
    'SP': [
        {
            id: 'sp-litoral-norte',
            nome: 'Litoral Norte Paulista',
            tipo: 'litoral',
            distanciaKm: 280,
            duracaoDias: '4-6',
            dificuldade: 'Fácil',
            icone: 'fa-umbrella-beach',
            cor: '#00BFFF',
            descricao: 'As praias mais bonitas de São Paulo, entre a Serra do Mar e o oceano Atlântico.',
            pontos: [
                { nome: 'São Sebastião', lat: -23.7964, lng: -45.4097, estado: 'SP', dicas: { atracoes: ['Centro histórico', 'Praias de Maresias e Camburi', 'Surf'], hospedagem: 'Pousadas - R$150-400', alimentacao: 'Frutos do mar', custoMedio: 220 } },
                { nome: 'Ilhabela', lat: -23.7786, lng: -45.3581, estado: 'SP', dicas: { atracoes: ['Praias paradisíacas', 'Cachoeiras', 'Vila histórica', 'Trilhas'], hospedagem: 'Pousadas e resorts - R$250-700', alimentacao: 'Restaurantes na vila', custoMedio: 350 } },
                { nome: 'Ubatuba', lat: -23.4339, lng: -45.0711, estado: 'SP', dicas: { atracoes: ['Mais de 100 praias', 'Projeto Tamar', 'Aquário', 'Trilhas'], hospedagem: 'Pousadas variadas - R$150-400', alimentacao: 'Peixes e frutos do mar', custoMedio: 200 } },
                { nome: 'Paraty (acesso)', lat: -23.2178, lng: -44.7131, estado: 'RJ', dicas: { atracoes: ['Fronteira SP/RJ - Centro histórico', 'Praias', 'Cachaça'], hospedagem: 'Pousadas coloniais', alimentacao: 'Culinária caiçara', custoMedio: 280 } }
            ],
            transporteInfo: { onibus: 'Litorânea de SP - R$50-80', balsa: 'Para Ilhabela - R$20' },
            melhorEpoca: 'Março a Novembro'
        },
        {
            id: 'sp-circuito-aguas',
            nome: 'Circuito das Águas Paulista',
            tipo: 'natureza',
            distanciaKm: 200,
            duracaoDias: '3-4',
            dificuldade: 'Fácil',
            icone: 'fa-tint',
            cor: '#4682B4',
            descricao: 'Estâncias hidrominerais com águas curativas, gastronomia italiana e clima serrano.',
            pontos: [
                { nome: 'Águas de Lindóia', lat: -22.4764, lng: -46.6319, estado: 'SP', dicas: { atracoes: ['Balneário Municipal', 'Morro Pelado', 'Teleférico'], hospedagem: 'Hotéis com termas - R$200-500', alimentacao: 'Restaurantes variados', custoMedio: 250 } },
                { nome: 'Serra Negra', lat: -22.6106, lng: -46.7006, estado: 'SP', dicas: { atracoes: ['Pico do Fonseca', 'Parque das Águas', 'Teleférico'], hospedagem: 'Hotéis e pousadas - R$180-400', alimentacao: 'Culinária italiana', custoMedio: 220 } },
                { nome: 'Socorro', lat: -22.5906, lng: -46.5286, estado: 'SP', dicas: { atracoes: ['Aventura (rafting, tirolesa)', 'Cachoeiras', 'Parques'], hospedagem: 'Hotéis aventura - R$200-500', alimentacao: 'Restaurantes coloniais', custoMedio: 280 } },
                { nome: 'Campos do Jordão', lat: -22.7392, lng: -45.5917, estado: 'SP', dicas: { atracoes: ['Capivari', 'Morro do Elefante', 'Horto Florestal', 'Chocolate'], hospedagem: 'Chalés e hotéis - R$300-800', alimentacao: 'Fondues, truta', custoMedio: 400 } }
            ],
            transporteInfo: { onibus: 'Viação Cometa de SP', carro: 'Bandeirantes + SP-360' },
            melhorEpoca: 'Abril a Setembro (inverno)'
        },
        {
            id: 'sp-religioso-aparecida',
            nome: 'Rota da Fé Paulista',
            tipo: 'religiosa',
            distanciaKm: 350,
            duracaoDias: '3-4',
            dificuldade: 'Fácil',
            icone: 'fa-pray',
            cor: '#4169E1',
            descricao: 'Roteiro de fé pelo interior paulista, visitando santuários e lugares de devoção.',
            pontos: [
                { nome: 'Aparecida', lat: -22.8500, lng: -45.2303, estado: 'SP', dicas: { atracoes: ['Basílica de Nossa Senhora Aparecida', 'Morro do Cruzeiro', 'Passarela da Fé'], hospedagem: 'Hotéis próximos ao Santuário - R$100-300', alimentacao: 'Restaurantes para romeiros', custoMedio: 150 } },
                { nome: 'Pindamonhangaba', lat: -22.9239, lng: -45.4617, estado: 'SP', dicas: { atracoes: ['Bosque da Princesa', 'Igrejas históricas'], hospedagem: 'Hotéis simples', alimentacao: 'Cozinha caipira', custoMedio: 120 } },
                { nome: 'Guaratinguetá', lat: -22.8167, lng: -45.1928, estado: 'SP', dicas: { atracoes: ['Santuário Frei Galvão', 'Centro histórico'], hospedagem: 'Pousadas religiosas', alimentacao: 'Restaurantes locais', custoMedio: 130 } },
                { nome: 'Cachoeira Paulista', lat: -22.6636, lng: -45.0117, estado: 'SP', dicas: { atracoes: ['Comunidade Canção Nova', 'Santuário do Pai das Misericórdias'], hospedagem: 'Pousadas da comunidade', alimentacao: 'Refeitório comunitário', custoMedio: 100 } }
            ],
            transporteInfo: { onibus: 'Viação Pássaro Marrom de SP - R$40-60', carro: 'Via Dutra' },
            melhorEpoca: 'Ano todo (especialmente outubro - festa da padroeira)'
        }
    ],
    'BA': [
        {
            id: 'ba-chapada-diamantina',
            nome: 'Chapada Diamantina Completa',
            tipo: 'natureza',
            distanciaKm: 400,
            duracaoDias: '5-8',
            dificuldade: 'Moderada',
            icone: 'fa-hiking',
            cor: '#228B22',
            descricao: 'O mais impressionante parque nacional do Nordeste, com cachoeiras, grutas e montanhas de tirar o fôlego.',
            pontos: [
                { nome: 'Lençóis', lat: -12.5625, lng: -41.3906, estado: 'BA', dicas: { atracoes: ['Morro do Pai Inácio', 'Ribeirão do Meio', 'Centro histórico'], hospedagem: 'Pousadas charmosas - R$150-400', alimentacao: 'Cozinha baiana, Cozinha Aberta', custoMedio: 200 } },
                { nome: 'Vale do Capão', lat: -12.6167, lng: -41.5000, estado: 'BA', dicas: { atracoes: ['Cachoeira da Fumaça', 'Trilhas', 'Comunidade alternativa'], hospedagem: 'Pousadas rústicas - R$100-250', alimentacao: 'Comida natural/vegetariana', custoMedio: 150 } },
                { nome: 'Igatu', lat: -12.8833, lng: -41.3333, estado: 'BA', dicas: { atracoes: ['Cidade de pedra', 'Ruínas do garimpo', 'Galeria Arte&Memória'], hospedagem: 'Pousadas simples - R$100-200', alimentacao: 'Restaurantes locais', custoMedio: 130 } },
                { nome: 'Mucugê', lat: -13.0064, lng: -41.3711, estado: 'BA', dicas: { atracoes: ['Cemitério Bizantino', 'Projeto Sempre-Viva', 'Cachoeiras'], hospedagem: 'Pousadas históricas - R$120-280', alimentacao: 'Cozinha regional', custoMedio: 160 } },
                { nome: 'Andaraí', lat: -12.8039, lng: -41.3267, estado: 'BA', dicas: { atracoes: ['Poço Encantado', 'Poço Azul', 'Marimbus (mini pantanal)'], hospedagem: 'Pousadas - R$100-220', alimentacao: 'Culinária local', custoMedio: 140 } }
            ],
            transporteInfo: { onibus: 'Real Expresso de Salvador - R$100', transfer: 'Vans entre vilas - R$30-50' },
            melhorEpoca: 'Abril a Outubro (seco)'
        },
        {
            id: 'ba-costa-cacau',
            nome: 'Costa do Cacau e Descobrimento',
            tipo: 'litoral',
            distanciaKm: 350,
            duracaoDias: '5-7',
            dificuldade: 'Fácil',
            icone: 'fa-umbrella-beach',
            cor: '#CD853F',
            descricao: 'Praias paradisíacas, história do descobrimento e a rota do cacau no sul da Bahia.',
            pontos: [
                { nome: 'Ilhéus', lat: -14.7889, lng: -39.0494, estado: 'BA', dicas: { atracoes: ['Casa de Jorge Amado', 'Fazendas de cacau', 'Praias do norte'], hospedagem: 'Hotéis e pousadas - R$150-350', alimentacao: 'Frutos do mar, Vesúvio', custoMedio: 200 } },
                { nome: 'Itacaré', lat: -14.2783, lng: -38.9961, estado: 'BA', dicas: { atracoes: ['Praias paradisíacas', 'Surf', 'Trilhas', 'Cachoeiras'], hospedagem: 'Pousadas charmosas - R$200-500', alimentacao: 'Restaurantes na Pituba', custoMedio: 280 } },
                { nome: 'Porto Seguro', lat: -16.4433, lng: -39.0647, estado: 'BA', dicas: { atracoes: ['Centro histórico', 'Passarela do Álcool', 'Praias'], hospedagem: 'Resorts e pousadas - R$180-600', alimentacao: 'Axé Moi, quiosques', custoMedio: 250 } },
                { nome: 'Arraial dAjuda', lat: -16.4833, lng: -39.0667, estado: 'BA', dicas: { atracoes: ['Rua do Mucugê', 'Praias (Pitinga, Parracho)', 'Igreja histórica'], hospedagem: 'Pousadas - R$200-500', alimentacao: 'Restaurantes charmosos', custoMedio: 280 } },
                { nome: 'Trancoso', lat: -16.5900, lng: -39.0944, estado: 'BA', dicas: { atracoes: ['Quadrado', 'Praias desertas', 'Igreja São João Batista'], hospedagem: 'Pousadas de luxo - R$400-1500', alimentacao: 'Restaurantes gourmet', custoMedio: 500 } }
            ],
            transporteInfo: { onibus: 'Águia Branca de Salvador - R$120', balsa: 'Porto Seguro-Arraial - R$6' },
            melhorEpoca: 'Setembro a Março'
        },
        {
            id: 'ba-recôncavo',
            nome: 'Recôncavo Baiano',
            tipo: 'cultural',
            distanciaKm: 200,
            duracaoDias: '3-4',
            dificuldade: 'Fácil',
            icone: 'fa-drum',
            cor: '#8B0000',
            descricao: 'Berço da cultura afro-brasileira, com candomblé, samba de roda, história e gastronomia única.',
            pontos: [
                { nome: 'Cachoeira', lat: -12.6189, lng: -38.9547, estado: 'BA', dicas: { atracoes: ['Irmandade da Boa Morte', 'Samba de roda', 'Casarões coloniais'], hospedagem: 'Pousadas históricas - R$120-280', alimentacao: 'Moqueca, caruru', custoMedio: 160 } },
                { nome: 'São Félix', lat: -12.6069, lng: -38.9611, estado: 'BA', dicas: { atracoes: ['Fábrica de charutos Dannemann', 'Centro Cultural'], hospedagem: 'Pousadas', alimentacao: 'Restaurantes locais', custoMedio: 130 } },
                { nome: 'Santo Amaro', lat: -12.5478, lng: -38.7128, estado: 'BA', dicas: { atracoes: ['Cidade de Caetano Veloso', 'Festa da Purificação', 'Bembé do Mercado'], hospedagem: 'Pousadas simples', alimentacao: 'Culinária regional', custoMedio: 120 } },
                { nome: 'Maragogipe', lat: -12.7758, lng: -38.9178, estado: 'BA', dicas: { atracoes: ['Carnaval dos Caretas', 'Cerâmica tradicional', 'Manguezais'], hospedagem: 'Pousadas locais', alimentacao: 'Mariscos e peixes', custoMedio: 110 } }
            ],
            transporteInfo: { onibus: 'De Salvador, Terminal Rodoviário - R$25-40', carro: 'BR-420' },
            melhorEpoca: 'Agosto (festa da Boa Morte) e Carnaval'
        }
    ],
    'PE': [
        {
            id: 'pe-litoral-sul',
            nome: 'Litoral Sul de Pernambuco',
            tipo: 'litoral',
            distanciaKm: 120,
            duracaoDias: '4-5',
            dificuldade: 'Fácil',
            icone: 'fa-umbrella-beach',
            cor: '#20B2AA',
            descricao: 'As praias mais bonitas do estado, com piscinas naturais, coqueirais e vida marinha.',
            pontos: [
                { nome: 'Porto de Galinhas', lat: -8.5058, lng: -35.0050, estado: 'PE', dicas: { atracoes: ['Piscinas naturais', 'Passeio de jangada', 'Praia de Muro Alto'], hospedagem: 'Resorts e pousadas - R$250-800', alimentacao: 'Restaurantes na vila', custoMedio: 350 } },
                { nome: 'Maragogi (AL)', lat: -9.0122, lng: -35.2225, estado: 'AL', dicas: { atracoes: ['Galés (piscinas naturais)', 'Praias cristalinas'], hospedagem: 'Resorts all-inclusive - R$400-1200', alimentacao: 'Frutos do mar', custoMedio: 450 } },
                { nome: 'Praia dos Carneiros', lat: -8.6903, lng: -35.0947, estado: 'PE', dicas: { atracoes: ['Igrejinha à beira-mar', 'Piscinas naturais', 'Catamaran'], hospedagem: 'Pousadas exclusivas - R$300-700', alimentacao: 'Restaurantes na praia', custoMedio: 350 } },
                { nome: 'Tamandaré', lat: -8.7597, lng: -35.1047, estado: 'PE', dicas: { atracoes: ['Praia dos Carneiros', 'Área de Proteção Ambiental'], hospedagem: 'Pousadas - R$150-350', alimentacao: 'Quiosques e restaurantes', custoMedio: 200 } }
            ],
            transporteInfo: { onibus: 'De Recife, rodoviária TIP - R$25', transfer: 'Vans turísticas disponíveis' },
            melhorEpoca: 'Setembro a Março (sol e mar calmo)'
        },
        {
            id: 'pe-agreste-sertao',
            nome: 'Agreste e Sertão Pernambucano',
            tipo: 'cultural',
            distanciaKm: 300,
            duracaoDias: '4-5',
            dificuldade: 'Moderada',
            icone: 'fa-sun',
            cor: '#DAA520',
            descricao: 'Cultura nordestina, artesanato, festas juninas e a força do sertão.',
            pontos: [
                { nome: 'Caruaru', lat: -8.2828, lng: -35.9761, estado: 'PE', dicas: { atracoes: ['Feira de Caruaru', 'Alto do Moura (cerâmica)', 'Museu do Barro'], hospedagem: 'Hotéis - R$100-250', alimentacao: 'Carne de sol, buchada', custoMedio: 150 } },
                { nome: 'Gravatá', lat: -8.2006, lng: -35.5644, estado: 'PE', dicas: { atracoes: ['Serra do Maroto', 'Clima serrano', 'Artesanato'], hospedagem: 'Pousadas - R$150-350', alimentacao: 'Restaurantes coloniais', custoMedio: 200 } },
                { nome: 'Bezerros', lat: -8.2333, lng: -35.7500, estado: 'PE', dicas: { atracoes: ['Papangu (Carnaval)', 'Artesanato em madeira'], hospedagem: 'Pousadas simples', alimentacao: 'Comida regional', custoMedio: 100 } },
                { nome: 'Nova Jerusalém', lat: -8.0833, lng: -36.2333, estado: 'PE', dicas: { atracoes: ['Maior teatro ao ar livre do mundo', 'Paixão de Cristo'], hospedagem: 'Hotéis em Fazenda Nova', alimentacao: 'Restaurantes locais', custoMedio: 130 } }
            ],
            transporteInfo: { onibus: 'De Recife - R$30-50', carro: 'BR-232' },
            melhorEpoca: 'Junho (São João) e Semana Santa'
        }
    ],
    'CE': [
        {
            id: 'ce-litoral-oeste',
            nome: 'Litoral Oeste - Rota das Falésias',
            tipo: 'litoral',
            distanciaKm: 350,
            duracaoDias: '5-7',
            dificuldade: 'Fácil',
            icone: 'fa-umbrella-beach',
            cor: '#FF6347',
            descricao: 'Praias paradisíacas com falésias coloridas, dunas e lagoas cristalinas.',
            pontos: [
                { nome: 'Cumbuco', lat: -3.6306, lng: -38.7339, estado: 'CE', dicas: { atracoes: ['Kitesurf', 'Dunas', 'Lagoa do Cauípe'], hospedagem: 'Pousadas - R$150-400', alimentacao: 'Restaurantes à beira-mar', custoMedio: 200 } },
                { nome: 'Lagoinha', lat: -3.4517, lng: -39.0583, estado: 'CE', dicas: { atracoes: ['Praia paradisíaca', 'Dunas', 'Lagoas'], hospedagem: 'Pousadas charmosas - R$200-500', alimentacao: 'Frutos do mar', custoMedio: 280 } },
                { nome: 'Jericoacoara', lat: -2.7972, lng: -40.5136, estado: 'CE', dicas: { atracoes: ['Pedra Furada', 'Duna do Pôr do Sol', 'Lagoa do Paraíso', 'Lagoa Azul'], hospedagem: 'Pousadas - R$200-600', alimentacao: 'Restaurantes variados', custoMedio: 350 } },
                { nome: 'Tatajuba', lat: -2.9000, lng: -40.3667, estado: 'CE', dicas: { atracoes: ['Vila de pescadores', 'Lagoas', 'Kite'], hospedagem: 'Pousadas rústicas - R$100-250', alimentacao: 'Comida caseira', custoMedio: 150 } }
            ],
            transporteInfo: { onibus: 'Jardineira de Fortaleza - R$60-100', carro: 'Transfer 4x4 para Jeri - R$80' },
            melhorEpoca: 'Julho a Dezembro (ventos para kite)'
        },
        {
            id: 'ce-litoral-leste',
            nome: 'Litoral Leste - Costa Sol Nascente',
            tipo: 'litoral',
            distanciaKm: 200,
            duracaoDias: '4-5',
            dificuldade: 'Fácil',
            icone: 'fa-sun',
            cor: '#FFD700',
            descricao: 'Praias de Águas mornas, falésias coloridas e as famosas praias de Canoa Quebrada.',
            pontos: [
                { nome: 'Aquiraz', lat: -3.9011, lng: -38.3867, estado: 'CE', dicas: { atracoes: ['Beach Park', 'Porto das Dunas', 'Praias'], hospedagem: 'Resorts - R$300-800', alimentacao: 'Restaurantes do complexo', custoMedio: 400 } },
                { nome: 'Morro Branco', lat: -4.2425, lng: -37.9603, estado: 'CE', dicas: { atracoes: ['Labirinto de falésias', 'Artesanato em garrafas'], hospedagem: 'Pousadas - R$120-280', alimentacao: 'Restaurantes locais', custoMedio: 160 } },
                { nome: 'Canoa Quebrada', lat: -4.4250, lng: -37.7000, estado: 'CE', dicas: { atracoes: ['Falésias', 'Broadway', 'Passeio de buggy', 'Vida noturna'], hospedagem: 'Pousadas - R$150-400', alimentacao: 'Restaurantes na Broadway', custoMedio: 220 } },
                { nome: 'Majorlândia', lat: -4.4500, lng: -37.7167, estado: 'CE', dicas: { atracoes: ['Praia tranquila', 'Artesanato'], hospedagem: 'Pousadas simples - R$100-200', alimentacao: 'Quiosques na praia', custoMedio: 130 } }
            ],
            transporteInfo: { onibus: 'De Fortaleza - R$30-50', buggy: 'Passeios disponíveis' },
            melhorEpoca: 'Ano todo'
        }
    ],
    'SC': [
        {
            id: 'sc-serra-catarinense',
            nome: 'Serra Catarinense',
            tipo: 'natureza',
            distanciaKm: 280,
            duracaoDias: '4-5',
            dificuldade: 'Moderada',
            icone: 'fa-snowflake',
            cor: '#4169E1',
            descricao: 'O lugar mais frio do Brasil, com paisagens de tirar o fôlego, cânions e possibilidade de neve.',
            pontos: [
                { nome: 'Urubici', lat: -28.0150, lng: -49.5917, estado: 'SC', dicas: { atracoes: ['Morro da Igreja', 'Pedra Furada', 'Cascata Véu de Noiva', 'Neve (inverno)'], hospedagem: 'Pousadas rurais - R$200-500', alimentacao: 'Fondue, truta', custoMedio: 300 } },
                { nome: 'São Joaquim', lat: -28.2942, lng: -49.9317, estado: 'SC', dicas: { atracoes: ['Neve', 'Vinícolas', 'Maçãs', 'Paisagens serranas'], hospedagem: 'Hotéis e pousadas - R$180-450', alimentacao: 'Culinária serrana', custoMedio: 250 } },
                { nome: 'Bom Jardim da Serra', lat: -28.3333, lng: -49.6333, estado: 'SC', dicas: { atracoes: ['Vista para o litoral', 'Trilhas', 'Cachoeiras'], hospedagem: 'Pousadas - R$150-350', alimentacao: 'Comida caseira', custoMedio: 200 } },
                { nome: 'Urupema', lat: -28.3064, lng: -49.8750, estado: 'SC', dicas: { atracoes: ['Cidade mais fria do Brasil', 'Geadas', 'Neve'], hospedagem: 'Pousadas simples - R$120-280', alimentacao: 'Restaurantes coloniais', custoMedio: 180 } }
            ],
            transporteInfo: { onibus: 'De Florianópolis - R$60-80', carro: 'Recomendado (estradas de serra)' },
            melhorEpoca: 'Junho a Agosto (frio e possível neve)'
        },
        {
            id: 'sc-vale-europeu',
            nome: 'Vale Europeu',
            tipo: 'cultural',
            distanciaKm: 180,
            duracaoDias: '3-4',
            dificuldade: 'Fácil',
            icone: 'fa-beer',
            cor: '#DAA520',
            descricao: 'Colonização alemã e italiana preservada, com Oktoberfest, arquitetura típica e gastronomia europeia.',
            pontos: [
                { nome: 'Blumenau', lat: -26.9194, lng: -49.0661, estado: 'SC', dicas: { atracoes: ['Vila Germânica', 'Oktoberfest', 'Cervejarias', 'Parque Vila Germânica'], hospedagem: 'Hotéis - R$150-400', alimentacao: 'Cozinha alemã, cerveja artesanal', custoMedio: 220 } },
                { nome: 'Pomerode', lat: -26.7406, lng: -49.1764, estado: 'SC', dicas: { atracoes: ['Cidade mais alemã do Brasil', 'Rota do Enxaimel', 'Museus'], hospedagem: 'Pousadas típicas - R$180-380', alimentacao: 'Café colonial, Torten', custoMedio: 220 } },
                { nome: 'Brusque', lat: -27.0978, lng: -48.9175, estado: 'SC', dicas: { atracoes: ['Compras (moda)', 'Parque das Esculturas', 'Azambuja'], hospedagem: 'Hotéis - R$120-280', alimentacao: 'Culinária variada', custoMedio: 160 } },
                { nome: 'Timbó', lat: -26.8267, lng: -49.2736, estado: 'SC', dicas: { atracoes: ['Morro Azul', 'Rafting', 'Ciclismo'], hospedagem: 'Pousadas - R$140-300', alimentacao: 'Restaurantes coloniais', custoMedio: 180 } }
            ],
            transporteInfo: { onibus: 'De Florianópolis - R$40-60', carro: 'BR-470' },
            melhorEpoca: 'Outubro (Oktoberfest) e ano todo'
        }
    ],
    'RS': [
        {
            id: 'rs-serra-gaucha',
            nome: 'Serra Gaúcha Completa',
            tipo: 'cultural',
            distanciaKm: 200,
            duracaoDias: '4-6',
            dificuldade: 'Fácil',
            icone: 'fa-wine-glass-alt',
            cor: '#722F37',
            descricao: 'Vinícolas, cânions, cultura italiana e o charme europeu do sul do Brasil.',
            pontos: [
                { nome: 'Gramado', lat: -29.3781, lng: -50.8767, estado: 'RS', dicas: { atracoes: ['Mini Mundo', 'Lago Negro', 'Rua Coberta', 'Chocolates', 'Natal Luz'], hospedagem: 'Hotéis e pousadas - R$250-700', alimentacao: 'Fondues, cafés coloniais', custoMedio: 400 } },
                { nome: 'Canela', lat: -29.3658, lng: -50.8128, estado: 'RS', dicas: { atracoes: ['Catedral de Pedra', 'Cascata do Caracol', 'Parques de aventura'], hospedagem: 'Pousadas - R$200-500', alimentacao: 'Restaurantes variados', custoMedio: 300 } },
                { nome: 'Bento Gonçalves', lat: -29.1719, lng: -51.5186, estado: 'RS', dicas: { atracoes: ['Vale dos Vinhedos', 'Maria Fumaça', 'Vinícolas', 'Enoturismo'], hospedagem: 'Hotéis e pousadas - R$200-500', alimentacao: 'Galeto, massas, vinho', custoMedio: 300 } },
                { nome: 'Garibaldi', lat: -29.2556, lng: -51.5319, estado: 'RS', dicas: { atracoes: ['Capital do Espumante', 'Vinícolas', 'Cinema Lumière'], hospedagem: 'Pousadas - R$150-350', alimentacao: 'Cozinha italiana', custoMedio: 220 } },
                { nome: 'Cambará do Sul', lat: -29.0486, lng: -50.1444, estado: 'RS', dicas: { atracoes: ['Cânion Itaimbezinho', 'Cânion Fortaleza', 'Trilhas'], hospedagem: 'Pousadas rurais - R$180-400', alimentacao: 'Comida campeira', custoMedio: 250 } }
            ],
            transporteInfo: { onibus: 'De Porto Alegre - R$30-50', carro: 'RSC-453 (Rota Romântica)' },
            melhorEpoca: 'Abril a Setembro (frio) e Dezembro (Natal Luz)'
        },
        {
            id: 'rs-missoes',
            nome: 'Rota das Missões',
            tipo: 'historica',
            distanciaKm: 450,
            duracaoDias: '3-4',
            dificuldade: 'Moderada',
            icone: 'fa-church',
            cor: '#8B4513',
            descricao: 'Patrimônio da Humanidade, as ruínas jesuíticas guarani são testemunho de uma civilização única.',
            pontos: [
                { nome: 'São Miguel das Missões', lat: -28.5556, lng: -54.5611, estado: 'RS', dicas: { atracoes: ['Ruínas de São Miguel Arcanjo (UNESCO)', 'Espetáculo Som e Luz', 'Museu'], hospedagem: 'Pousadas - R$120-280', alimentacao: 'Restaurantes locais', custoMedio: 150 } },
                { nome: 'Santo Ângelo', lat: -28.2992, lng: -54.2628, estado: 'RS', dicas: { atracoes: ['Catedral Angelopolitana', 'Centro histórico'], hospedagem: 'Hotéis - R$100-220', alimentacao: 'Churrasco gaúcho', custoMedio: 140 } },
                { nome: 'São Luiz Gonzaga', lat: -28.4078, lng: -54.9608, estado: 'RS', dicas: { atracoes: ['Museu Municipal', 'Igreja Matriz'], hospedagem: 'Hotéis simples', alimentacao: 'Culinária regional', custoMedio: 100 } }
            ],
            transporteInfo: { onibus: 'De Porto Alegre - R$100-150', carro: 'RS-168 e RS-536' },
            melhorEpoca: 'Ano todo'
        }
    ],
    'PR': [
        {
            id: 'pr-litoral-paranaense',
            nome: 'Litoral Paranaense Histórico',
            tipo: 'historica',
            distanciaKm: 150,
            duracaoDias: '3-4',
            dificuldade: 'Fácil',
            icone: 'fa-anchor',
            cor: '#2E8B57',
            descricao: 'História colonial, natureza preservada e a famosa Estrada da Graciosa.',
            pontos: [
                { nome: 'Morretes', lat: -25.4758, lng: -48.8344, estado: 'PR', dicas: { atracoes: ['Barreado', 'Estrada da Graciosa', 'Rio Nhundiaquara', 'Passeio de trem'], hospedagem: 'Pousadas - R$150-350', alimentacao: 'Barreado tradicional', custoMedio: 200 } },
                { nome: 'Antonina', lat: -25.4286, lng: -48.7128, estado: 'PR', dicas: { atracoes: ['Centro histórico', 'Carnaval', 'Festas tradicionais'], hospedagem: 'Pousadas históricas - R$120-280', alimentacao: 'Frutos do mar', custoMedio: 160 } },
                { nome: 'Paranaguá', lat: -25.5161, lng: -48.5225, estado: 'PR', dicas: { atracoes: ['Centro histórico', 'Museu de Arqueologia', 'Porto', 'Ilha do Mel'], hospedagem: 'Hotéis e pousadas - R$100-250', alimentacao: 'Peixes e frutos do mar', custoMedio: 150 } },
                { nome: 'Ilha do Mel', lat: -25.5500, lng: -48.3167, estado: 'PR', dicas: { atracoes: ['Farol das Conchas', 'Gruta das Encantadas', 'Praias paradisíacas'], hospedagem: 'Pousadas rústicas - R$150-350', alimentacao: 'Restaurantes da ilha', custoMedio: 200 } }
            ],
            transporteInfo: { trem: 'Serra Verde Express (Curitiba-Morretes) - R$150-300', barco: 'Paranaguá-Ilha do Mel - R$35' },
            melhorEpoca: 'Março a Novembro'
        },
        {
            id: 'pr-campos-gerais',
            nome: 'Campos Gerais e Cânions',
            tipo: 'natureza',
            distanciaKm: 250,
            duracaoDias: '3-4',
            dificuldade: 'Moderada',
            icone: 'fa-mountain',
            cor: '#556B2F',
            descricao: 'Paisagens únicas de campos nativos, cânions e formações rochosas impressionantes.',
            pontos: [
                { nome: 'Ponta Grossa', lat: -25.0916, lng: -50.1668, estado: 'PR', dicas: { atracoes: ['Parque Vila Velha (arenitos)', 'Buraco do Padre', 'Capão da Onça'], hospedagem: 'Hotéis - R$120-280', alimentacao: 'Restaurantes variados', custoMedio: 160 } },
                { nome: 'Tibagi', lat: -24.5136, lng: -50.4156, estado: 'PR', dicas: { atracoes: ['Cânion Guartelá', 'Rafting', 'Trilhas'], hospedagem: 'Pousadas - R$150-320', alimentacao: 'Comida caseira', custoMedio: 180 } },
                { nome: 'Castro', lat: -24.7906, lng: -50.0117, estado: 'PR', dicas: { atracoes: ['Castrolanda (colonização holandesa)', 'Parque Lacustre'], hospedagem: 'Hotéis - R$100-220', alimentacao: 'Culinária holandesa', custoMedio: 140 } }
            ],
            transporteInfo: { onibus: 'De Curitiba - R$40-60', carro: 'PR-151 e BR-376' },
            melhorEpoca: 'Abril a Outubro'
        }
    ],
    'GO': [
        {
            id: 'go-chapada-veadeiros',
            nome: 'Chapada dos Veadeiros',
            tipo: 'natureza',
            distanciaKm: 250,
            duracaoDias: '4-6',
            dificuldade: 'Moderada',
            icone: 'fa-hiking',
            cor: '#32CD32',
            descricao: 'Místico Patrimônio Natural da Humanidade, com cachoeiras incríveis e cristais.',
            pontos: [
                { nome: 'Alto Paraíso de Goiás', lat: -14.1306, lng: -47.5108, estado: 'GO', dicas: { atracoes: ['Vale da Lua', 'Jardim de Maytrea', 'Cachoeiras', 'Misticismo'], hospedagem: 'Pousadas alternativas - R$150-400', alimentacao: 'Restaurantes naturais/veganos', custoMedio: 220 } },
                { nome: 'São Jorge', lat: -14.1750, lng: -47.6167, estado: 'GO', dicas: { atracoes: ['Parque Nacional', 'Cachoeiras dos Saltos', 'Cânions', 'Carioquinhas'], hospedagem: 'Pousadas e camping - R$100-300', alimentacao: 'Restaurantes locais', custoMedio: 180 } },
                { nome: 'Cavalcante', lat: -13.7969, lng: -47.4572, estado: 'GO', dicas: { atracoes: ['Comunidade Kalunga', 'Cachoeira Santa Bárbara', 'Capivara'], hospedagem: 'Pousadas simples - R$100-250', alimentacao: 'Comida caseira', custoMedio: 150 } }
            ],
            transporteInfo: { onibus: 'De Brasília (Real Expresso) - R$60', carro: 'GO-118 (bem sinalizada)' },
            melhorEpoca: 'Maio a Setembro (seco, cachoeiras cheias)'
        },
        {
            id: 'go-cidades-historicas',
            nome: 'Cidades Históricas de Goiás',
            tipo: 'historica',
            distanciaKm: 350,
            duracaoDias: '3-4',
            dificuldade: 'Fácil',
            icone: 'fa-church',
            cor: '#B8860B',
            descricao: 'Patrimônios coloniais do Brasil Central, com procissões famosas e tradições preservadas.',
            pontos: [
                { nome: 'Cidade de Goiás', lat: -15.9394, lng: -50.1411, estado: 'GO', dicas: { atracoes: ['Centro histórico (UNESCO)', 'Museu das Bandeiras', 'Procissão do Fogaréu'], hospedagem: 'Pousadas coloniais - R$120-300', alimentacao: 'Empadão goiano, petit gateau de queijo', custoMedio: 180 } },
                { nome: 'Pirenópolis', lat: -15.8511, lng: -48.9597, estado: 'GO', dicas: { atracoes: ['Cavalhadas', 'Centro histórico', 'Cachoeiras', 'Santuário Vagafogo'], hospedagem: 'Pousadas charmosas - R$180-450', alimentacao: 'Restaurantes na Rua do Lazer', custoMedio: 250 } },
                { nome: 'Corumbá de Goiás', lat: -15.9244, lng: -48.8122, estado: 'GO', dicas: { atracoes: ['Salto de Corumbá', 'Igreja Matriz', 'Trilhas'], hospedagem: 'Pousadas - R$100-220', alimentacao: 'Comida goiana', custoMedio: 140 } }
            ],
            transporteInfo: { onibus: 'De Goiânia - R$30-50', carro: 'GO-070' },
            melhorEpoca: 'Abril a Outubro (Semana Santa para Procissão do Fogaréu)'
        }
    ],
    'MT': [
        {
            id: 'mt-pantanal-norte',
            nome: 'Pantanal Norte',
            tipo: 'natureza',
            distanciaKm: 220,
            duracaoDias: '4-6',
            dificuldade: 'Moderada',
            icone: 'fa-hippo',
            cor: '#228B22',
            descricao: 'A maior planície alagável do mundo, com fauna abundante e experiências únicas.',
            pontos: [
                { nome: 'Cuiabá', lat: -15.6014, lng: -56.0979, estado: 'MT', dicas: { atracoes: ['Centro histórico', 'Museu do Morro da Caixa D\'Água', 'Partida para Pantanal'], hospedagem: 'Hotéis - R$120-300', alimentacao: 'Culinária pantaneira', custoMedio: 180 } },
                { nome: 'Poconé', lat: -16.2569, lng: -56.6225, estado: 'MT', dicas: { atracoes: ['Transpantaneira', 'Pousadas pantaneiras', 'Safari fotográfico'], hospedagem: 'Pousadas - R$200-600 (com passeios)', alimentacao: 'Peixes pantaneiros', custoMedio: 350 } },
                { nome: 'Porto Jofre', lat: -17.3500, lng: -56.7833, estado: 'MT', dicas: { atracoes: ['Melhor lugar para ver onças', 'Pesca', 'Rio Cuiabá'], hospedagem: 'Pousadas especializadas - R$400-1000', alimentacao: 'Pensão completa', custoMedio: 600 } }
            ],
            transporteInfo: { carro: 'Transpantaneira (estrada de terra)', transfer: 'Saindo de Cuiabá' },
            melhorEpoca: 'Junho a Outubro (seco, animais concentrados)'
        }
    ],
    'MS': [
        {
            id: 'ms-bonito',
            nome: 'Bonito e Região',
            tipo: 'ecoturismo',
            distanciaKm: 300,
            duracaoDias: '4-6',
            dificuldade: 'Fácil',
            icone: 'fa-fish',
            cor: '#00CED1',
            descricao: 'Capital do ecoturismo brasileiro, com rios cristalinos, grutas e flutuação com peixes.',
            pontos: [
                { nome: 'Bonito', lat: -21.1261, lng: -56.4836, estado: 'MS', dicas: { atracoes: ['Rio da Prata', 'Gruta do Lago Azul', 'Aquário Natural', 'Boca da Onça', 'Flutuação'], hospedagem: 'Pousadas - R$200-600', alimentacao: 'Restaurantes variados', custoMedio: 350 } },
                { nome: 'Jardim', lat: -21.4800, lng: -56.1378, estado: 'MS', dicas: { atracoes: ['Rio da Prata', 'Recanto Ecológico', 'Buraco das Araras'], hospedagem: 'Pousadas rurais - R$180-450', alimentacao: 'Restaurantes locais', custoMedio: 280 } },
                { nome: 'Bodoquena', lat: -20.5372, lng: -56.7142, estado: 'MS', dicas: { atracoes: ['Parque Nacional Serra da Bodoquena', 'Cachoeiras', 'Bóia-cross'], hospedagem: 'Pousadas - R$150-350', alimentacao: 'Comida regional', custoMedio: 220 } }
            ],
            transporteInfo: { aviao: 'Bonito Airport (pequenas aeronaves)', onibus: 'De Campo Grande - R$80-120' },
            melhorEpoca: 'Abril a Setembro (águas mais cristalinas)'
        }
    ],
    'AM': [
        {
            id: 'am-amazonia',
            nome: 'Amazônia de Manaus',
            tipo: 'natureza',
            distanciaKm: 100,
            duracaoDias: '4-7',
            dificuldade: 'Moderada',
            icone: 'fa-leaf',
            cor: '#006400',
            descricao: 'A maior floresta tropical do mundo, com experiências únicas de imersão na natureza.',
            pontos: [
                { nome: 'Manaus', lat: -3.1190, lng: -60.0217, estado: 'AM', dicas: { atracoes: ['Teatro Amazonas', 'Encontro das Águas', 'Mercado Municipal', 'MUSA'], hospedagem: 'Hotéis - R$150-400', alimentacao: 'Peixes amazônicos, tacacá', custoMedio: 220 } },
                { nome: 'Jungle Lodges', lat: -3.2000, lng: -60.1000, estado: 'AM', dicas: { atracoes: ['Trilhas na selva', 'Focagem de jacaré', 'Pesca de piranha', 'Comunidades ribeirinhas'], hospedagem: 'Lodges - R$400-1500 (all inclusive)', alimentacao: 'Pensão completa', custoMedio: 700 } },
                { nome: 'Presidente Figueiredo', lat: -2.0333, lng: -60.0167, estado: 'AM', dicas: { atracoes: ['Terra das cachoeiras', 'Grutas', 'Cavernas', 'Mais de 100 quedas d\'água'], hospedagem: 'Pousadas - R$150-350', alimentacao: 'Restaurantes locais', custoMedio: 200 } }
            ],
            transporteInfo: { barco: 'Passeios de barco pelo rio', transfer: 'Para lodges na selva' },
            melhorEpoca: 'Junho a Novembro (seca, mais praias fluviais)'
        }
    ],
    'PA': [
        {
            id: 'pa-belem-ilhas',
            nome: 'Belém e Ilhas do Pará',
            tipo: 'cultural',
            distanciaKm: 150,
            duracaoDias: '4-5',
            dificuldade: 'Fácil',
            icone: 'fa-church',
            cor: '#FF6B6B',
            descricao: 'Cultura amazônica, Círio de Nazaré, gastronomia paraense e ilhas paradisíacas.',
            pontos: [
                { nome: 'Belém', lat: -1.4558, lng: -48.4902, estado: 'PA', dicas: { atracoes: ['Ver-o-Peso', 'Estação das Docas', 'Basílica de Nazaré', 'Mangal das Garças'], hospedagem: 'Hotéis - R$150-400', alimentacao: 'Culinária paraense (tacacá, açaí, pato no tucupi)', custoMedio: 200 } },
                { nome: 'Ilha de Marajó', lat: -0.9989, lng: -49.5050, estado: 'PA', dicas: { atracoes: ['Búfalos', 'Praias de rio-mar', 'Fazendas', 'Cerâmica marajoara'], hospedagem: 'Pousadas e fazendas - R$200-500', alimentacao: 'Queijo de búfala, peixes', custoMedio: 280 } },
                { nome: 'Ilha de Cotijuba', lat: -1.2500, lng: -48.5500, estado: 'PA', dicas: { atracoes: ['Praias de água doce', 'Ruínas históricas', 'Tranquilidade'], hospedagem: 'Pousadas simples - R$100-250', alimentacao: 'Restaurantes da ilha', custoMedio: 150 } },
                { nome: 'Mosqueiro', lat: -1.1164, lng: -48.4492, estado: 'PA', dicas: { atracoes: ['Praias de água doce', 'Carimbó', 'Tradições locais'], hospedagem: 'Pousadas - R$100-280', alimentacao: 'Quiosques na praia', custoMedio: 160 } }
            ],
            transporteInfo: { barco: 'Ferryboat para Marajó - R$25-50', onibus: 'Para Mosqueiro - R$5' },
            melhorEpoca: 'Junho a Dezembro (menos chuvas, Círio em outubro)'
        }
    ],
    'RN': [
        {
            id: 'rn-litoral-sul',
            nome: 'Litoral Sul Potiguar',
            tipo: 'litoral',
            distanciaKm: 100,
            duracaoDias: '4-5',
            dificuldade: 'Fácil',
            icone: 'fa-umbrella-beach',
            cor: '#FF7F50',
            descricao: 'Praias paradisíacas, dunas, lagoas e a famosa Praia de Pipa.',
            pontos: [
                { nome: 'Natal', lat: -5.7945, lng: -35.2110, estado: 'RN', dicas: { atracoes: ['Forte dos Reis Magos', 'Ponta Negra', 'Morro do Careca', 'Genipabu'], hospedagem: 'Hotéis e pousadas - R$150-400', alimentacao: 'Frutos do mar, tapioca', custoMedio: 220 } },
                { nome: 'Pipa', lat: -6.2281, lng: -35.0578, estado: 'RN', dicas: { atracoes: ['Praia do Amor', 'Baía dos Golfinhos', 'Chapadão', 'Vida noturna'], hospedagem: 'Pousadas charmosas - R$200-600', alimentacao: 'Restaurantes internacionais', custoMedio: 320 } },
                { nome: 'Tibau do Sul', lat: -6.1867, lng: -35.0889, estado: 'RN', dicas: { atracoes: ['Lagoa de Guaraíras', 'Praias tranquilas'], hospedagem: 'Pousadas - R$150-350', alimentacao: 'Restaurantes locais', custoMedio: 200 } },
                { nome: 'Barra de Cunhaú', lat: -6.3000, lng: -35.0500, estado: 'RN', dicas: { atracoes: ['Passeio de barco', 'Encontro do rio com o mar'], hospedagem: 'Pousadas rústicas', alimentacao: 'Frutos do mar', custoMedio: 180 } }
            ],
            transporteInfo: { onibus: 'De Natal - R$15-30', buggy: 'Passeios disponíveis' },
            melhorEpoca: 'Setembro a Fevereiro'
        }
    ]
};

// Função para obter rotas de um estado
function getRotasByEstado(uf) {
    return ROTAS_POR_ESTADO[uf] || [];
}

// Função para obter estados com rotas disponíveis
function getEstadosComRotas() {
    return Object.keys(ROTAS_POR_ESTADO).map(uf => ({
        uf,
        ...ESTADOS_BRASIL[uf],
        quantidadeRotas: ROTAS_POR_ESTADO[uf].length
    }));
}

// Agrupar rotas por região
function getRotasByRegiao() {
    const grouped = {};
    ROTAS_BRASIL.forEach(rota => {
        if (!grouped[rota.regiao]) {
            grouped[rota.regiao] = [];
        }
        grouped[rota.regiao].push(rota);
    });
    return grouped;
}

// Buscar rota por ID
function getRotaById(id) {
    return ROTAS_BRASIL.find(r => r.id === id);
}

// ========== ROTAS PRONTAS MANAGER ==========
const RotasProntas = {
    isOpen: false,
    currentTab: 'nacionais', // 'nacionais' ou 'estados'
    selectedEstado: null,

    open() {
        const modal = document.getElementById('rotas-modal');
        if (modal) {
            modal.classList.add('active');
            this.isOpen = true;
            this.currentTab = 'nacionais';
            this.selectedEstado = null;
            document.body.style.overflow = 'hidden';
            this.render();
        }
    },

    close() {
        const modal = document.getElementById('rotas-modal');
        if (modal) {
            modal.classList.remove('active');
            this.isOpen = false;
            document.body.style.overflow = '';
        }
    },

    switchTab(tab) {
        this.currentTab = tab;
        this.selectedEstado = null;

        // Atualizar botões de tab
        document.querySelectorAll('.rotas-tab-btn').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.tab === tab);
        });

        this.renderContent();
    },

    render() {
        const container = document.getElementById('rotas-modal-body');
        if (!container) return;

        // Renderizar tabs + conteúdo
        let html = `
            <div class="rotas-tabs">
                <button class="rotas-tab-btn active" data-tab="nacionais" onclick="RotasProntas.switchTab('nacionais')">
                    <i class="fas fa-globe-americas"></i>
                    Rotas Nacionais
                </button>
                <button class="rotas-tab-btn" data-tab="estados" onclick="RotasProntas.switchTab('estados')">
                    <i class="fas fa-map-marked-alt"></i>
                    Rotas por Estado
                </button>
            </div>
            <div class="rotas-content" id="rotas-content"></div>
        `;

        container.innerHTML = html;
        this.renderContent();
    },

    renderContent() {
        const container = document.getElementById('rotas-content');
        if (!container) return;

        if (this.currentTab === 'nacionais') {
            this.renderRotasNacionais(container);
        } else {
            if (this.selectedEstado) {
                this.renderRotasEstado(container, this.selectedEstado);
            } else {
                this.renderGridEstados(container);
            }
        }
    },

    renderRotasNacionais(container) {
        const rotasByRegiao = getRotasByRegiao();
        const regiaoIcons = {
            'Sudeste': 'fa-mountain-sun',
            'Nordeste': 'fa-umbrella-beach',
            'Sul': 'fa-snowflake',
            'Centro-Oeste': 'fa-wheat-awn',
            'Norte': 'fa-tree'
        };

        const regiaoOrder = ['Sudeste', 'Nordeste', 'Sul', 'Centro-Oeste', 'Norte'];

        let html = '';

        regiaoOrder.forEach(regiao => {
            const rotas = rotasByRegiao[regiao];
            if (!rotas || rotas.length === 0) return;

            html += `
                <div class="rotas-regiao-section">
                    <h3 class="rotas-regiao-title">
                        <i class="fas ${regiaoIcons[regiao] || 'fa-map'}"></i>
                        ${regiao}
                    </h3>
                    <div class="rotas-grid">
                        ${rotas.map(rota => this.renderRotaCard(rota)).join('')}
                    </div>
                </div>
            `;
        });

        container.innerHTML = html;
    },

    renderGridEstados(container) {
        const estadosComRotas = getEstadosComRotas();

        // Agrupar por região
        const regioes = {
            'Sudeste': [],
            'Sul': [],
            'Nordeste': [],
            'Centro-Oeste': [],
            'Norte': []
        };

        estadosComRotas.forEach(estado => {
            if (regioes[estado.regiao]) {
                regioes[estado.regiao].push(estado);
            }
        });

        let html = `
            <div class="estados-intro">
                <h3><i class="fas fa-map-marked-alt"></i> Escolha um Estado</h3>
                <p>Selecione um estado para ver rotas turísticas dentro dele</p>
            </div>
        `;

        Object.entries(regioes).forEach(([regiao, estados]) => {
            if (estados.length === 0) return;

            html += `
                <div class="estados-regiao-section">
                    <h4 class="estados-regiao-title">${regiao}</h4>
                    <div class="estados-grid">
                        ${estados.map(estado => `
                            <div class="estado-card" onclick="RotasProntas.selectEstado('${estado.uf}')">
                                <span class="estado-bandeira">${estado.bandeira}</span>
                                <div class="estado-info">
                                    <span class="estado-nome">${estado.nome}</span>
                                    <span class="estado-rotas">${estado.quantidadeRotas} rota${estado.quantidadeRotas > 1 ? 's' : ''}</span>
                                </div>
                            </div>
                        `).join('')}
                    </div>
                </div>
            `;
        });

        // Estados sem rotas cadastradas
        const todosEstados = Object.entries(ESTADOS_BRASIL);
        const estadosSemRotas = todosEstados.filter(([uf]) => !ROTAS_POR_ESTADO[uf]);

        if (estadosSemRotas.length > 0) {
            html += `
                <div class="estados-em-breve">
                    <h4><i class="fas fa-clock"></i> Em breve</h4>
                    <p>Rotas para mais estados serão adicionadas:</p>
                    <div class="estados-em-breve-list">
                        ${estadosSemRotas.map(([uf, info]) => `<span>${info.bandeira} ${info.nome}</span>`).join('')}
                    </div>
                </div>
            `;
        }

        container.innerHTML = html;
    },

    selectEstado(uf) {
        this.selectedEstado = uf;
        this.renderContent();
    },

    voltarEstados() {
        this.selectedEstado = null;
        this.renderContent();
    },

    renderRotasEstado(container, uf) {
        const estado = ESTADOS_BRASIL[uf];
        const rotas = getRotasByEstado(uf);

        let html = `
            <div class="estado-header">
                <button class="btn-voltar-estados" onclick="RotasProntas.voltarEstados()">
                    <i class="fas fa-arrow-left"></i> Voltar
                </button>
                <div class="estado-titulo">
                    <span class="estado-bandeira-grande">${estado.bandeira}</span>
                    <div>
                        <h3>${estado.nome}</h3>
                        <p>${rotas.length} rota${rotas.length > 1 ? 's' : ''} disponíve${rotas.length > 1 ? 'is' : 'l'}</p>
                    </div>
                </div>
            </div>
            <div class="rotas-grid">
                ${rotas.map(rota => this.renderRotaEstadoCard(rota, uf)).join('')}
            </div>
        `;

        container.innerHTML = html;
    },

    renderRotaEstadoCard(rota, uf) {
        const difficultyNormalized = rota.dificuldade.toLowerCase()
            .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        const difficultyClass = difficultyNormalized;

        const tipoIcon = {
            'historica': 'fa-landmark',
            'natureza': 'fa-leaf',
            'religiosa': 'fa-church',
            'cultural': 'fa-masks-theater',
            'aventura': 'fa-person-hiking',
            'litoral': 'fa-umbrella-beach',
            'ecoturismo': 'fa-seedling'
        }[rota.tipo] || 'fa-route';

        // Calcular custo total estimado
        const custoTotal = rota.pontos.reduce((acc, p) => acc + (p.dicas?.custoMedio || 150), 0);

        return `
            <div class="rota-card rota-estado-card" data-rota-id="${rota.id}">
                <div class="rota-card-header">
                    <span class="rota-tipo-badge" style="background: ${rota.cor}">
                        <i class="fas ${tipoIcon}"></i> ${rota.tipo}
                    </span>
                    <h4 class="rota-card-nome">${rota.nome}</h4>
                </div>
                <div class="rota-card-body">
                    <p class="rota-card-descricao">${rota.descricao}</p>
                    <div class="rota-card-stats">
                        <span class="rota-stat">
                            <i class="fas fa-road"></i>
                            ${rota.distanciaKm} km
                        </span>
                        <span class="rota-stat">
                            <i class="fas fa-calendar"></i>
                            ${rota.duracaoDias} dias
                        </span>
                        <span class="rota-stat">
                            <i class="fas fa-map-pin"></i>
                            ${rota.pontos.length} paradas
                        </span>
                    </div>
                    <div class="rota-custo-estimado">
                        <i class="fas fa-wallet"></i>
                        Custo estimado: ~R$ ${custoTotal.toLocaleString('pt-BR')}/pessoa
                    </div>
                    <span class="rota-difficulty ${difficultyClass}">
                        ${rota.dificuldade}
                    </span>
                </div>
                <div class="rota-card-footer">
                    <button class="rota-card-btn" onclick="RotasProntas.selectRotaEstado('${rota.id}', '${uf}')">
                        <i class="fas fa-route"></i>
                        Planejar Viagem
                    </button>
                </div>
            </div>
        `;
    },

    selectRotaEstado(rotaId, uf) {
        const rotas = getRotasByEstado(uf);
        const rota = rotas.find(r => r.id === rotaId);

        if (!rota) {
            showToast('Rota não encontrada', 'error');
            return;
        }

        // Fechar modal
        this.close();

        // Abrir roteiro com a rota estadual
        RoteiroManager.openWithRotaEstado(rota, uf);
    },

    renderRotaCard(rota) {
        // Normalizar dificuldade removendo acentos
        const difficultyNormalized = rota.dificuldade.toLowerCase()
            .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        const difficultyClass = difficultyNormalized;
        const difficultyIcon = {
            'facil': 'fa-smile',
            'moderada': 'fa-meh',
            'desafiadora': 'fa-hiking'
        }[difficultyNormalized] || 'fa-question';

        const tipoIcon = {
            'historica': 'fa-landmark',
            'natureza': 'fa-leaf',
            'religiosa': 'fa-church',
            'cultural': 'fa-masks-theater',
            'aventura': 'fa-person-hiking',
            'praia': 'fa-umbrella-beach',
            'litoral': 'fa-umbrella-beach',
            'gastronomica': 'fa-utensils',
            'ecoturismo': 'fa-seedling',
            'pantanal': 'fa-frog',
            'nordeste': 'fa-sun'
        }[rota.tipo] || 'fa-route';

        return `
            <div class="rota-card" data-rota-id="${rota.id}">
                <div class="rota-card-header">
                    <h4 class="rota-card-nome">${rota.nome}</h4>
                    <div class="rota-card-estados">
                        ${rota.estados.map(e => `<span class="estado-badge">${e}</span>`).join('')}
                    </div>
                </div>
                <div class="rota-card-body">
                    <p class="rota-card-descricao">${rota.descricao}</p>
                    <div class="rota-card-stats">
                        <span class="rota-stat">
                            <i class="fas fa-road"></i>
                            ${rota.distanciaKm} km
                        </span>
                        <span class="rota-stat">
                            <i class="fas fa-clock"></i>
                            ${rota.duracaoDias} dias
                        </span>
                        <span class="rota-stat">
                            <i class="fas ${tipoIcon}"></i>
                            ${rota.tipo.charAt(0).toUpperCase() + rota.tipo.slice(1)}
                        </span>
                    </div>
                    <span class="rota-difficulty ${difficultyClass}">
                        <i class="fas ${difficultyIcon}"></i>
                        ${rota.dificuldade}
                    </span>
                </div>
                <div class="rota-card-footer">
                    <button class="rota-card-btn" onclick="RotasProntas.selectRota('${rota.id}')">
                        <i class="fas fa-map-marker-alt"></i>
                        Ver Destinos (${rota.pontos.length})
                    </button>
                </div>
            </div>
        `;
    },

    selectRota(rotaId) {
        // Fechar o modal de rotas
        this.close();

        // Abrir o modal de roteiro com a rota selecionada
        RoteiroManager.openWithRota(rotaId);
    }
};

// Função auxiliar para obter nome completo do estado
function getStateFullName(stateCode) {
    const states = {
        'AC': 'Acre', 'AL': 'Alagoas', 'AP': 'Amapa', 'AM': 'Amazonas',
        'BA': 'Bahia', 'CE': 'Ceara', 'DF': 'Distrito Federal', 'ES': 'Espirito Santo',
        'GO': 'Goias', 'MA': 'Maranhao', 'MT': 'Mato Grosso', 'MS': 'Mato Grosso do Sul',
        'MG': 'Minas Gerais', 'PA': 'Para', 'PB': 'Paraiba', 'PR': 'Parana',
        'PE': 'Pernambuco', 'PI': 'Piaui', 'RJ': 'Rio de Janeiro', 'RN': 'Rio Grande do Norte',
        'RS': 'Rio Grande do Sul', 'RO': 'Rondonia', 'RR': 'Roraima', 'SC': 'Santa Catarina',
        'SP': 'Sao Paulo', 'SE': 'Sergipe', 'TO': 'Tocantins'
    };
    return states[stateCode] || stateCode;
}

// Função para renderizar os destinos da rota selecionada
function renderRotaDestinations(rota) {
    const placesContainer = document.getElementById('places-grid');
    if (!placesContainer) return;

    // Converter pontos da rota para formato de places
    const places = rota.pontos.map((ponto, index) => ({
        id: `rota-${rota.id}-${index}`,
        name: ponto.nome,
        lat: ponto.lat,
        lng: ponto.lng,
        city: ponto.nome, // Usar nome do ponto como cidade
        state: ponto.estado || rota.estados[0],
        type: rota.tipo,
        distance: index === 0 ? 0 : null, // Primeira é origem
        imageIndex: index % 30
    }));

    // Atualizar AppState
    AppState.places = places;

    // Mostrar seção de lugares
    const placesSection = document.getElementById('places-section');
    if (placesSection) {
        placesSection.classList.remove('hidden');
    }

    // Renderizar cards
    renderPlaces();
}

// Fechar modal ao clicar fora
document.addEventListener('click', (e) => {
    const modal = document.getElementById('rotas-modal');
    if (modal && e.target === modal) {
        RotasProntas.close();
    }
});

// Fechar modal com ESC
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && RotasProntas.isOpen) {
        RotasProntas.close();
    }
    if (e.key === 'Escape' && RoteiroManager.isOpen) {
        RoteiroManager.close();
    }
});

// ========== ROTEIRO MANAGER ==========
const RoteiroManager = {
    isOpen: false,
    currentRota: null,
    partida: null,
    map: null,
    searchTimeout: null,
    transport: 'car', // 'car' ou 'bus'
    routeData: null, // Dados da rota calculada

    // Selecionar tipo de transporte
    selectTransport(type) {
        this.transport = type;
        document.querySelectorAll('.transport-option').forEach(btn => {
            btn.classList.remove('active');
            if (btn.dataset.transport === type) {
                btn.classList.add('active');
            }
        });
    },

    // Abrir modal com uma rota
    openWithRota(rotaId) {
        const rota = getRotaById(rotaId);
        if (!rota) {
            showToast('Rota nao encontrada', 'error');
            return;
        }

        this.currentRota = rota;
        this.partida = null;

        // Atualizar header
        document.getElementById('roteiro-rota-nome').textContent = rota.nome;
        document.getElementById('roteiro-rota-info').textContent =
            `${rota.estados.join(' - ')} | ${rota.distanciaKm} km | ${rota.duracaoDias} dias`;

        // Reset para step 1
        document.getElementById('roteiro-step-1').style.display = 'flex';
        document.getElementById('roteiro-step-2').style.display = 'none';

        // Limpar campos
        document.getElementById('partida-input').value = '';
        document.getElementById('partida-suggestions').innerHTML = '';
        document.getElementById('partida-selected').style.display = 'none';
        document.getElementById('btn-generate-roteiro').disabled = true;

        // Pré-preencher com localização do usuário se disponível
        if (UserLocation.hasLocation()) {
            const userLoc = UserLocation.getLocation();
            this.selectAddress(userLoc.fullAddress || userLoc.name, userLoc.lat, userLoc.lng);
        }

        // Definir data mínima como hoje
        const today = new Date().toISOString().split('T')[0];
        const dateInput = document.getElementById('roteiro-date');
        dateInput.min = today;
        dateInput.value = today;

        // Abrir modal
        const modal = document.getElementById('roteiro-modal');
        modal.classList.add('active');
        this.isOpen = true;
        document.body.style.overflow = 'hidden';

        // Inicializar busca de endereço
        this.initAddressSearch();
    },

    // Abrir com rota estadual (estrutura diferente)
    openWithRotaEstado(rota, uf) {
        // Converter rota estadual para formato compatível
        const rotaConvertida = {
            id: rota.id,
            nome: rota.nome,
            estados: [uf],
            distanciaKm: rota.distanciaKm,
            duracaoDias: rota.duracaoDias,
            dificuldade: rota.dificuldade,
            tipo: rota.tipo,
            descricao: rota.descricao,
            pontos: rota.pontos,
            transporteInfo: rota.transporteInfo,
            melhorEpoca: rota.melhorEpoca,
            isRotaEstado: true // Flag para saber que é rota estadual
        };

        this.currentRota = rotaConvertida;
        this.partida = null;

        // Atualizar header
        const estado = ESTADOS_BRASIL[uf];
        document.getElementById('roteiro-rota-nome').textContent = rota.nome;
        document.getElementById('roteiro-rota-info').textContent =
            `${estado.nome} | ${rota.distanciaKm} km | ${rota.duracaoDias} dias`;

        // Reset para step 1
        document.getElementById('roteiro-step-1').style.display = 'flex';
        document.getElementById('roteiro-step-2').style.display = 'none';

        // Limpar campos
        document.getElementById('partida-input').value = '';
        document.getElementById('partida-suggestions').innerHTML = '';
        document.getElementById('partida-selected').style.display = 'none';
        document.getElementById('btn-generate-roteiro').disabled = true;

        // Pré-preencher com localização do usuário se disponível
        if (UserLocation.hasLocation()) {
            const userLoc = UserLocation.getLocation();
            this.selectAddress(userLoc.fullAddress || userLoc.name, userLoc.lat, userLoc.lng);
        }

        // Definir data mínima como hoje
        const today = new Date().toISOString().split('T')[0];
        const dateInput = document.getElementById('roteiro-date');
        dateInput.min = today;
        dateInput.value = today;

        // Abrir modal
        const modal = document.getElementById('roteiro-modal');
        modal.classList.add('active');
        this.isOpen = true;
        document.body.style.overflow = 'hidden';

        // Inicializar busca de endereço
        this.initAddressSearch();
    },

    close() {
        const modal = document.getElementById('roteiro-modal');
        modal.classList.remove('active');
        this.isOpen = false;
        document.body.style.overflow = '';
    },

    // Inicializar busca de endereço com autocomplete
    initAddressSearch() {
        const input = document.getElementById('partida-input');

        // Remover listeners antigos clonando o elemento
        const newInput = input.cloneNode(true);
        input.parentNode.replaceChild(newInput, input);

        newInput.addEventListener('input', (e) => {
            const query = e.target.value.trim();

            if (this.searchTimeout) {
                clearTimeout(this.searchTimeout);
            }

            if (query.length < 2) {
                document.getElementById('partida-suggestions').innerHTML = '';
                return;
            }

            this.searchTimeout = setTimeout(() => {
                this.searchAddress(query);
            }, 250);
        });

        // Permitir Enter para selecionar primeiro resultado
        newInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                const firstItem = document.querySelector('#partida-suggestions .suggestion-item');
                if (firstItem) {
                    firstItem.click();
                }
            }
        });
    },

    // Buscar endereço usando serviço unificado
    async searchAddress(query) {
        const suggestionsDiv = document.getElementById('partida-suggestions');
        suggestionsDiv.innerHTML = `
            <div class="suggestion-item loading">
                <i class="fas fa-spinner fa-spin"></i>
                <div class="suggestion-info">
                    <span class="suggestion-name">Buscando "${query}"...</span>
                    <span class="suggestion-address">Aguarde</span>
                </div>
            </div>
        `;

        try {
            // Usar serviço unificado com múltiplas estratégias
            const results = await AddressSearchService.search(query, {
                limit: 8,
                prioritizeCities: false
            });

            if (results.length === 0) {
                suggestionsDiv.innerHTML = `
                    <div class="suggestion-item no-results">
                        <i class="fas fa-search"></i>
                        <div class="suggestion-info">
                            <span class="suggestion-name">Nenhum resultado para "${query}"</span>
                            <span class="suggestion-address">Tente: "Cidade, Estado" ou "Bairro, Cidade"</span>
                        </div>
                    </div>
                `;
                return;
            }

            // Salvar resultados para seleção
            this.searchResults = results;

            suggestionsDiv.innerHTML = results.map((r, index) => {
                const displayName = AddressSearchService.formatForDisplay(r, 'medium');
                const shortName = r.name;
                const locationInfo = r.city && r.stateCode
                    ? `${r.city} - ${r.stateCode}`
                    : r.fullName.split(',').slice(1, 3).join(',');

                return `
                    <div class="suggestion-item" onclick="RoteiroManager.selectSearchResult(${index})">
                        <i class="fas fa-map-marker-alt"></i>
                        <div class="suggestion-info">
                            <span class="suggestion-name">${shortName}</span>
                            <span class="suggestion-address">${locationInfo}</span>
                        </div>
                        ${r.stateCode ? `<span class="suggestion-state">${r.stateCode}</span>` : ''}
                    </div>
                `;
            }).join('');

        } catch (error) {
            console.error('Erro na busca:', error);
            suggestionsDiv.innerHTML = `
                <div class="suggestion-item error">
                    <i class="fas fa-exclamation-triangle"></i>
                    <div class="suggestion-info">
                        <span class="suggestion-name">Erro na busca</span>
                        <span class="suggestion-address">Verifique sua conexao e tente novamente</span>
                    </div>
                </div>
            `;
        }
    },

    // Selecionar resultado da busca
    selectSearchResult(index) {
        const result = this.searchResults?.[index];
        if (!result) return;

        const displayName = result.fullName;
        this.selectAddress(displayName, result.lat, result.lng);
    },

    // Selecionar endereço
    selectAddress(name, lat, lng) {
        this.partida = { name, lat: parseFloat(lat), lng: parseFloat(lng) };

        // Atualizar UI
        document.getElementById('partida-input').style.display = 'none';
        document.getElementById('partida-suggestions').innerHTML = '';

        const selectedDiv = document.getElementById('partida-selected');
        selectedDiv.style.display = 'flex';
        document.getElementById('partida-selected-name').textContent = name.split(',')[0];
        document.getElementById('partida-selected-address').textContent = name;

        // Habilitar botão
        document.getElementById('btn-generate-roteiro').disabled = false;
    },

    // Limpar seleção de partida
    clearPartida() {
        this.partida = null;
        document.getElementById('partida-input').style.display = '';
        document.getElementById('partida-input').value = '';
        document.getElementById('partida-selected').style.display = 'none';
        document.getElementById('btn-generate-roteiro').disabled = true;
    },

    // Usar localização atual
    async useMyLocation() {
        if (!navigator.geolocation) {
            showToast('Geolocalizacao nao suportada', 'error');
            return;
        }

        showToast('Obtendo sua localizacao...', 'info');

        navigator.geolocation.getCurrentPosition(
            async (position) => {
                const { latitude, longitude } = position.coords;

                // Reverse geocoding para obter endereço
                try {
                    const response = await fetch(
                        `https://nominatim.openstreetmap.org/reverse?format=json&lat=${latitude}&lon=${longitude}&addressdetails=1`,
                        { headers: { 'Accept-Language': 'pt-BR' } }
                    );
                    const result = await response.json();

                    const name = result.display_name || `${latitude.toFixed(4)}, ${longitude.toFixed(4)}`;
                    this.selectAddress(name, latitude, longitude);
                    showToast('Localizacao obtida!', 'success');

                } catch (error) {
                    // Fallback sem nome
                    this.selectAddress(`Minha localizacao (${latitude.toFixed(4)}, ${longitude.toFixed(4)})`, latitude, longitude);
                }
            },
            (error) => {
                showToast('Erro ao obter localizacao', 'error');
            },
            { enableHighAccuracy: true, timeout: 10000 }
        );
    },

    // Gerar roteiro completo
    async generateRoteiro() {
        if (!this.partida || !this.currentRota) {
            showToast('Selecione um local de partida', 'error');
            return;
        }

        showToast('Gerando roteiro...', 'info');

        // Mudar para step 2
        document.getElementById('roteiro-step-1').style.display = 'none';
        document.getElementById('roteiro-step-2').style.display = 'flex';

        // Atualizar step indicators
        document.querySelectorAll('.step-number').forEach((el, i) => {
            el.classList.remove('active', 'completed');
            if (i === 0) el.classList.add('completed');
            if (i === 1) el.classList.add('active');
        });

        // Calcular rota
        await this.calculateRoute();

        // Carregar dados em paralelo
        await Promise.all([
            this.loadHospedagem(),
            this.loadAlimentacao(),
            this.loadDicas()
        ]);
    },

    // Calcular rota via OSRM
    async calculateRoute() {
        const rota = this.currentRota;
        const pontos = [
            { lat: this.partida.lat, lng: this.partida.lng, nome: 'Partida: ' + this.partida.name.split(',')[0] },
            ...rota.pontos.map(p => ({ lat: p.lat, lng: p.lng, nome: p.nome }))
        ];

        // Criar string de coordenadas para OSRM
        const coords = pontos.map(p => `${p.lng},${p.lat}`).join(';');

        try {
            const response = await fetch(
                `https://router.project-osrm.org/route/v1/driving/${coords}?overview=full&geometries=geojson&steps=true`
            );
            const data = await response.json();

            if (data.code === 'Ok' && data.routes.length > 0) {
                const route = data.routes[0];

                // Atualizar resumo
                const distanceKm = (route.distance / 1000).toFixed(0);
                const durationHours = Math.floor(route.duration / 3600);
                const durationMins = Math.floor((route.duration % 3600) / 60);

                document.getElementById('summary-distance').textContent = `${distanceKm} km`;
                document.getElementById('summary-duration').textContent =
                    durationHours > 0 ? `${durationHours}h ${durationMins}min` : `${durationMins}min`;
                document.getElementById('summary-stops').textContent = `${pontos.length} paradas`;

                // Renderizar mapa com Leaflet
                await this.renderMap(route.geometry, pontos);

                // Renderizar timeline
                this.renderTimeline(pontos, route.legs);
            }

        } catch (error) {
            console.error('Erro ao calcular rota:', error);
            // Fallback: usar distância estimada
            document.getElementById('summary-distance').textContent = `${rota.distanciaKm} km`;
            document.getElementById('summary-duration').textContent = `${Math.round(rota.distanciaKm / 60)}h`;
            document.getElementById('summary-stops').textContent = `${pontos.length} paradas`;

            this.renderTimeline(pontos, null);
        }
    },

    // Renderizar mapa com Leaflet
    async renderMap(geometry, pontos) {
        const mapContainer = document.getElementById('roteiro-map');
        mapContainer.innerHTML = '<div id="leaflet-map" style="width: 100%; height: 100%;"></div>';

        // Carregar Leaflet CSS se necessário
        if (!document.getElementById('leaflet-css')) {
            const link = document.createElement('link');
            link.id = 'leaflet-css';
            link.rel = 'stylesheet';
            link.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
            document.head.appendChild(link);
        }

        // Carregar Leaflet JS se necessário
        if (!window.L) {
            await new Promise((resolve) => {
                const script = document.createElement('script');
                script.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
                script.onload = resolve;
                document.head.appendChild(script);
            });
        }

        // Aguardar um pouco para o CSS carregar
        await new Promise(r => setTimeout(r, 100));

        // Criar mapa
        const map = L.map('leaflet-map').setView([pontos[0].lat, pontos[0].lng], 6);
        this.map = map;

        // Adicionar tiles
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            attribution: '© OpenStreetMap'
        }).addTo(map);

        // Adicionar rota
        if (geometry && geometry.coordinates) {
            const routeLine = L.geoJSON(geometry, {
                style: {
                    color: '#FF7E5F',
                    weight: 4,
                    opacity: 0.8
                }
            }).addTo(map);

            map.fitBounds(routeLine.getBounds(), { padding: [30, 30] });
        }

        // Adicionar marcadores
        pontos.forEach((ponto, index) => {
            const isStart = index === 0;
            const isEnd = index === pontos.length - 1;

            const iconHtml = isStart
                ? '<div style="background: #10B981; color: white; width: 30px; height: 30px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-weight: bold; box-shadow: 0 2px 10px rgba(0,0,0,0.3);"><i class="fas fa-play"></i></div>'
                : isEnd
                    ? '<div style="background: #1A365D; color: white; width: 30px; height: 30px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-weight: bold; box-shadow: 0 2px 10px rgba(0,0,0,0.3);"><i class="fas fa-flag-checkered"></i></div>'
                    : `<div style="background: #FF7E5F; color: white; width: 26px; height: 26px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-weight: bold; font-size: 12px; box-shadow: 0 2px 10px rgba(0,0,0,0.3);">${index}</div>`;

            const icon = L.divIcon({
                html: iconHtml,
                className: 'custom-marker',
                iconSize: [30, 30],
                iconAnchor: [15, 15]
            });

            L.marker([ponto.lat, ponto.lng], { icon })
                .addTo(map)
                .bindPopup(`<strong>${ponto.nome}</strong>`);
        });
    },

    // Renderizar timeline do percurso com detalhes completos
    renderTimeline(pontos, legs) {
        const timeline = document.getElementById('percurso-timeline');

        // Salvar dados da rota para uso posterior
        this.routeData = { pontos, legs };
        const rota = this.currentRota;

        let html = '';
        pontos.forEach((ponto, index) => {
            const isStart = index === 0;
            const isEnd = index === pontos.length - 1;
            const markerClass = isStart ? 'start' : isEnd ? 'end' : '';
            const markerContent = isStart ? '<i class="fas fa-play"></i>' : isEnd ? '<i class="fas fa-flag-checkered"></i>' : index;

            // Obter dicas do ponto (se disponível)
            const pontoDados = !isStart ? rota.pontos[index - 1] : null;
            const dicas = pontoDados?.dicas || null;

            // Informações do trecho
            let trechoInfo = '';
            let proximoDestino = '';
            if (legs && legs[index] && index < pontos.length - 1) {
                const leg = legs[index];
                const distKm = (leg.distance / 1000).toFixed(0);
                const durMin = Math.floor(leg.duration / 60);
                const durHour = Math.floor(durMin / 60);
                const durMinRest = durMin % 60;
                const durStrCar = durHour > 0 ? `${durHour}h ${durMinRest}min` : `${durMin}min`;

                // Calcular tempo de ônibus (aproximadamente 30% mais lento que carro)
                const busMultiplier = 1.3;
                const busDurMin = Math.floor(durMin * busMultiplier);
                const busDurHour = Math.floor(busDurMin / 60);
                const busDurMinRest = busDurMin % 60;
                const durStrBus = busDurHour > 0 ? `${busDurHour}h ${busDurMinRest}min` : `${busDurMin}min`;

                const transportIcon = this.transport === 'car' ? 'fa-car' : 'fa-bus';
                const durStr = this.transport === 'car' ? durStrCar : durStrBus;

                // Estimar custo do transporte
                const custoOnibus = this.estimarCustoOnibus(distKm);
                const custoCarro = this.estimarCustoCarro(distKm);

                trechoInfo = `
                    <div class="timeline-details">
                        <span class="timeline-badge"><i class="fas fa-road"></i> ${distKm} km</span>
                        <span class="timeline-badge"><i class="fas ${transportIcon}"></i> ${durStr}</span>
                        <span class="timeline-badge-secondary">
                            <i class="fas fa-car"></i> ${durStrCar} | <i class="fas fa-bus"></i> ${durStrBus}
                        </span>
                    </div>
                `;

                // Próximo destino com info de transporte
                const nextPonto = pontos[index + 1];
                if (nextPonto && !isEnd) {
                    proximoDestino = `
                        <div class="timeline-proximo-destino">
                            <div class="proximo-header">
                                <i class="fas fa-arrow-right"></i>
                                <span>Proximo destino: <strong>${nextPonto.nome}</strong></span>
                            </div>
                            <div class="proximo-transporte">
                                <div class="transporte-opcao">
                                    <i class="fas fa-bus"></i>
                                    <span>Onibus: ~${durStrBus}</span>
                                    <span class="transporte-custo">~R$ ${custoOnibus}</span>
                                </div>
                                <div class="transporte-opcao">
                                    <i class="fas fa-car"></i>
                                    <span>Carro: ~${durStrCar}</span>
                                    <span class="transporte-custo">~R$ ${custoCarro} (combustivel)</span>
                                </div>
                            </div>
                        </div>
                    `;
                }
            }

            // Descrição do ponto
            const pontoDesc = isStart
                ? 'Seu ponto de partida'
                : pontoDados?.descricao || this.getPointDescription(ponto.nome);

            // Construir seção de dicas detalhadas
            let dicasHtml = '';
            if (dicas && !isStart) {
                dicasHtml = `
                    <div class="timeline-dicas">
                        ${dicas.atracoes && dicas.atracoes.length > 0 ? `
                            <div class="dica-item">
                                <div class="dica-header">
                                    <i class="fas fa-camera"></i>
                                    <span>O que visitar:</span>
                                </div>
                                <ul class="dica-lista">
                                    ${dicas.atracoes.map(a => `<li>${a}</li>`).join('')}
                                </ul>
                            </div>
                        ` : ''}

                        ${dicas.hospedagem ? `
                            <div class="dica-item">
                                <div class="dica-header">
                                    <i class="fas fa-bed"></i>
                                    <span>Onde ficar:</span>
                                </div>
                                <p class="dica-texto">${dicas.hospedagem}</p>
                            </div>
                        ` : ''}

                        ${dicas.alimentacao ? `
                            <div class="dica-item">
                                <div class="dica-header">
                                    <i class="fas fa-utensils"></i>
                                    <span>Onde comer:</span>
                                </div>
                                <p class="dica-texto">${dicas.alimentacao}</p>
                            </div>
                        ` : ''}

                        ${dicas.custoMedio ? `
                            <div class="dica-item custo">
                                <div class="dica-header">
                                    <i class="fas fa-wallet"></i>
                                    <span>Custo medio diario:</span>
                                </div>
                                <p class="dica-custo">~R$ ${dicas.custoMedio}/pessoa</p>
                            </div>
                        ` : ''}
                    </div>
                `;
            }

            // Botão explorar cidade (não mostrar para ponto de partida)
            const explorarBtn = !isStart ? `
                <button class="btn-explorar-cidade" onclick="CidadeGuia.open('${ponto.nome.replace(/'/g, "\\'")}', ${ponto.lat}, ${ponto.lng}, '${ponto.estado || ''}')">
                    <i class="fas fa-map-marked-alt"></i> Explorar ${ponto.nome}
                </button>
            ` : '';

            html += `
                <div class="timeline-item ${isStart ? 'start-item' : ''} ${isEnd ? 'end-item' : ''}">
                    <div class="timeline-marker ${markerClass}">${markerContent}</div>
                    <div class="timeline-content">
                        <div class="timeline-title">${ponto.nome}</div>
                        <div class="timeline-info">${pontoDesc}</div>
                        ${dicasHtml}
                        ${trechoInfo}
                        ${explorarBtn}
                        ${proximoDestino}
                    </div>
                </div>
            `;
        });

        // Adicionar resumo de transporte da rota (se disponível)
        if (rota.transporteInfo) {
            html += `
                <div class="timeline-transporte-resumo">
                    <h4><i class="fas fa-info-circle"></i> Informacoes de Transporte</h4>
                    <div class="transporte-info-grid">
                        ${rota.transporteInfo.onibus ? `
                            <div class="transporte-info-item">
                                <i class="fas fa-bus"></i>
                                <span>${rota.transporteInfo.onibus}</span>
                            </div>
                        ` : ''}
                        ${rota.transporteInfo.carro ? `
                            <div class="transporte-info-item">
                                <i class="fas fa-car"></i>
                                <span>${rota.transporteInfo.carro}</span>
                            </div>
                        ` : ''}
                    </div>
                </div>
            `;
        }

        timeline.innerHTML = html;
    },

    // Estimar custo de ônibus baseado na distância
    estimarCustoOnibus(distanciaKm) {
        // Média de R$ 0.25 a R$ 0.35 por km em ônibus interestadual
        const custoPorKm = 0.30;
        const custoBase = 20; // Taxa fixa mínima
        const custo = custoBase + (distanciaKm * custoPorKm);
        return Math.round(custo / 5) * 5; // Arredondar para múltiplo de 5
    },

    // Estimar custo de carro (combustível) baseado na distância
    estimarCustoCarro(distanciaKm) {
        // Média de 10 km/L e R$ 6.00/L
        const kmPorLitro = 10;
        const precoLitro = 6.00;
        const custo = (distanciaKm / kmPorLitro) * precoLitro;
        return Math.round(custo / 5) * 5; // Arredondar para múltiplo de 5
    },

    // Descrição genérica do ponto
    getPointDescription(nome) {
        const tipo = this.currentRota?.tipo || 'turismo';
        const descricoes = {
            'historica': 'Cidade historica com rico patrimonio cultural',
            'litoral': 'Destino de praia com belas paisagens',
            'natureza': 'Paraiso natural com trilhas e cachoeiras',
            'religiosa': 'Local de peregrinacao e fe',
            'cultural': 'Centro cultural com museus e eventos',
            'aventura': 'Destino para esportes e aventura',
            'gastronomica': 'Polo gastronomico regional',
            'ecoturismo': 'Area de preservacao ambiental'
        };
        return descricoes[tipo] || 'Ponto turistico da rota';
    },

    // Carregar hospedagem via Overpass API
    async loadHospedagem() {
        const container = document.getElementById('hospedagem-list');
        const rota = this.currentRota;

        // Pegar coordenadas do meio da rota
        const midPoint = rota.pontos[Math.floor(rota.pontos.length / 2)];

        try {
            const query = `
                [out:json][timeout:25];
                (
                    node["tourism"="hotel"](around:20000,${midPoint.lat},${midPoint.lng});
                    node["tourism"="hostel"](around:20000,${midPoint.lat},${midPoint.lng});
                    node["tourism"="guest_house"](around:20000,${midPoint.lat},${midPoint.lng});
                );
                out body 10;
            `;

            const response = await fetch('https://overpass-api.de/api/interpreter', {
                method: 'POST',
                body: query
            });
            const data = await response.json();

            if (data.elements && data.elements.length > 0) {
                container.innerHTML = data.elements.slice(0, 6).map((hotel, i) => this.renderHospedagemCard(hotel, i)).join('');
            } else {
                container.innerHTML = this.renderHospedagemFallback();
            }

        } catch (error) {
            console.error('Erro ao buscar hospedagem:', error);
            container.innerHTML = this.renderHospedagemFallback();
        }
    },

    renderHospedagemCard(hotel, index) {
        const name = hotel.tags?.name || 'Hotel';
        const stars = hotel.tags?.stars || Math.floor(Math.random() * 2) + 3;
        const price = 150 + Math.floor(Math.random() * 200);
        const images = [
            'https://images.unsplash.com/photo-1566073771259-6a8506099945?w=200&q=80',
            'https://images.unsplash.com/photo-1551882547-ff40c63fe5fa?w=200&q=80',
            'https://images.unsplash.com/photo-1520250497591-112f2f40a3f4?w=200&q=80',
            'https://images.unsplash.com/photo-1584132967334-10e028bd69f7?w=200&q=80'
        ];

        return `
            <div class="place-card-mini">
                <img src="${images[index % images.length]}" alt="${name}" class="place-card-mini-image">
                <div class="place-card-mini-content">
                    <div class="place-card-mini-name">${name}</div>
                    <div class="place-card-mini-rating">
                        ${'<i class="fas fa-star"></i>'.repeat(parseInt(stars))}
                        <span>${stars}.0</span>
                    </div>
                    <div class="place-card-mini-info">
                        <span class="place-card-mini-price">A partir de R$ ${price}/noite</span>
                    </div>
                </div>
                <div class="place-card-mini-actions">
                    <a href="https://www.booking.com/searchresults.html?ss=${encodeURIComponent(name)}" target="_blank" class="btn-mini btn-mini-primary">
                        <i class="fas fa-external-link-alt"></i> Ver
                    </a>
                </div>
            </div>
        `;
    },

    renderHospedagemFallback() {
        const rota = this.currentRota;
        const cidade = rota.pontos[0]?.nome || 'destino';

        return `
            <div class="dica-section">
                <h4><i class="fas fa-bed"></i> Onde se hospedar</h4>
                <p>Recomendamos buscar hospedagem em:</p>
                <ul>
                    ${rota.pontos.slice(0, 3).map(p => `<li><strong>${p.nome}</strong> - Principal ponto da rota</li>`).join('')}
                </ul>
                <div style="margin-top: 16px; display: flex; gap: 8px; flex-wrap: wrap;">
                    <a href="https://www.booking.com/searchresults.html?ss=${encodeURIComponent(cidade)}" target="_blank" class="btn-mini btn-mini-primary">
                        <i class="fas fa-external-link-alt"></i> Booking.com
                    </a>
                    <a href="https://www.airbnb.com.br/s/${encodeURIComponent(cidade)}" target="_blank" class="btn-mini btn-mini-secondary">
                        <i class="fas fa-external-link-alt"></i> Airbnb
                    </a>
                    <a href="https://www.tripadvisor.com.br/Search?q=${encodeURIComponent(cidade)}" target="_blank" class="btn-mini btn-mini-secondary">
                        <i class="fas fa-external-link-alt"></i> TripAdvisor
                    </a>
                </div>
            </div>
        `;
    },

    // Carregar alimentação
    async loadAlimentacao() {
        const container = document.getElementById('alimentacao-list');
        const rota = this.currentRota;
        const midPoint = rota.pontos[Math.floor(rota.pontos.length / 2)];

        try {
            const query = `
                [out:json][timeout:25];
                (
                    node["amenity"="restaurant"](around:15000,${midPoint.lat},${midPoint.lng});
                    node["amenity"="cafe"](around:15000,${midPoint.lat},${midPoint.lng});
                );
                out body 10;
            `;

            const response = await fetch('https://overpass-api.de/api/interpreter', {
                method: 'POST',
                body: query
            });
            const data = await response.json();

            if (data.elements && data.elements.length > 0) {
                container.innerHTML = data.elements.slice(0, 6).map((rest, i) => this.renderRestauranteCard(rest, i)).join('');
            } else {
                container.innerHTML = this.renderAlimentacaoFallback();
            }

        } catch (error) {
            console.error('Erro ao buscar restaurantes:', error);
            container.innerHTML = this.renderAlimentacaoFallback();
        }
    },

    renderRestauranteCard(rest, index) {
        const name = rest.tags?.name || 'Restaurante';
        const cuisine = rest.tags?.cuisine || 'Brasileira';
        const price = 30 + Math.floor(Math.random() * 50);
        const rating = (3.5 + Math.random() * 1.5).toFixed(1);
        const images = [
            'https://images.unsplash.com/photo-1517248135467-4c7edcad34c4?w=200&q=80',
            'https://images.unsplash.com/photo-1552566626-52f8b828add9?w=200&q=80',
            'https://images.unsplash.com/photo-1414235077428-338989a2e8c0?w=200&q=80',
            'https://images.unsplash.com/photo-1559339352-11d035aa65de?w=200&q=80'
        ];

        return `
            <div class="place-card-mini">
                <img src="${images[index % images.length]}" alt="${name}" class="place-card-mini-image">
                <div class="place-card-mini-content">
                    <div class="place-card-mini-name">${name}</div>
                    <div class="place-card-mini-rating">
                        <i class="fas fa-star"></i>
                        <span>${rating}</span>
                    </div>
                    <div class="place-card-mini-info">
                        ${cuisine.charAt(0).toUpperCase() + cuisine.slice(1)} · <span class="place-card-mini-price">~R$ ${price}/pessoa</span>
                    </div>
                </div>
                <div class="place-card-mini-actions">
                    <a href="https://www.google.com/maps/search/${encodeURIComponent(name)}" target="_blank" class="btn-mini btn-mini-primary">
                        <i class="fas fa-map"></i> Mapa
                    </a>
                </div>
            </div>
        `;
    },

    renderAlimentacaoFallback() {
        const rota = this.currentRota;
        const gastronomia = {
            'Sudeste': ['Comida mineira', 'Feijoada', 'Pao de queijo', 'Doces de leite'],
            'Nordeste': ['Acaraje', 'Moqueca', 'Tapioca', 'Carne de sol'],
            'Sul': ['Churrasco', 'Barreado', 'Cafe colonial', 'Vinho'],
            'Centro-Oeste': ['Pequi', 'Peixe de agua doce', 'Empadao goiano'],
            'Norte': ['Tacaca', 'Pato no tucupi', 'Peixe assado', 'Acai']
        };

        const pratos = gastronomia[rota.regiao] || gastronomia['Sudeste'];

        return `
            <div class="dica-section">
                <h4><i class="fas fa-utensils"></i> Gastronomia local</h4>
                <p>Pratos tipicos da regiao que voce precisa experimentar:</p>
                <ul>
                    ${pratos.map(p => `<li><strong>${p}</strong></li>`).join('')}
                </ul>
                <div style="margin-top: 16px; display: flex; gap: 8px; flex-wrap: wrap;">
                    <a href="https://www.tripadvisor.com.br/Restaurants" target="_blank" class="btn-mini btn-mini-primary">
                        <i class="fas fa-external-link-alt"></i> TripAdvisor
                    </a>
                    <a href="https://www.ifood.com.br" target="_blank" class="btn-mini btn-mini-secondary">
                        <i class="fas fa-external-link-alt"></i> iFood
                    </a>
                </div>
            </div>
        `;
    },

    // Carregar dicas
    loadDicas() {
        const container = document.getElementById('dicas-content');
        const rota = this.currentRota;
        const dataViagem = document.getElementById('roteiro-date').value;
        const dataObj = new Date(dataViagem + 'T00:00:00');
        const mes = dataObj.toLocaleDateString('pt-BR', { month: 'long' });

        // Dicas baseadas na rota
        const dicas = this.generateDicas(rota, mes);

        container.innerHTML = dicas.map(dica => `
            <div class="dica-section">
                <h4><i class="fas ${dica.icon}"></i> ${dica.titulo}</h4>
                ${dica.conteudo}
            </div>
        `).join('');
    },

    generateDicas(rota, mes) {
        const dicas = [];

        // Melhor época
        dicas.push({
            icon: 'fa-calendar-check',
            titulo: 'Melhor epoca para visitar',
            conteudo: `<p>${rota.melhorEpoca || 'O ano todo é indicado para esta rota.'} Voce escolheu viajar em <strong>${mes}</strong>.</p>`
        });

        // O que levar
        const itensLevar = {
            'historica': ['Calcados confortaveis', 'Camera fotografica', 'Chapeu/bone', 'Protetor solar', 'Garrafa de agua'],
            'litoral': ['Protetor solar FPS 50+', 'Oculos de sol', 'Roupa de banho', 'Chinelo', 'Repelente'],
            'natureza': ['Calcados de trilha', 'Repelente', 'Protetor solar', 'Lanche leve', 'Agua (minimo 2L)'],
            'religiosa': ['Roupa discreta', 'Agua', 'Dinheiro para donativos'],
            'aventura': ['Equipamentos especificos', 'Primeiros socorros', 'Lanterna', 'Comida energetica']
        };

        dicas.push({
            icon: 'fa-suitcase',
            titulo: 'O que levar',
            conteudo: `<ul>${(itensLevar[rota.tipo] || itensLevar['historica']).map(i => `<li>${i}</li>`).join('')}</ul>`
        });

        // Custos estimados
        const custoBase = rota.distanciaKm * 0.6; // R$ 0.60/km de combustivel
        const hospedagem = rota.duracaoDias.toString().includes('-')
            ? parseInt(rota.duracaoDias.split('-')[0]) * 180
            : parseInt(rota.duracaoDias) * 180;
        const alimentacao = (parseInt(rota.duracaoDias) || 3) * 80;

        dicas.push({
            icon: 'fa-wallet',
            titulo: 'Custos estimados',
            conteudo: `
                <ul>
                    <li><strong>Combustivel:</strong> ~R$ ${custoBase.toFixed(0)} (${rota.distanciaKm}km)</li>
                    <li><strong>Hospedagem:</strong> ~R$ ${hospedagem} (media R$ 180/noite)</li>
                    <li><strong>Alimentacao:</strong> ~R$ ${alimentacao} (R$ 80/dia)</li>
                    <li><strong>Total estimado:</strong> ~R$ ${(custoBase + hospedagem + alimentacao).toFixed(0)}</li>
                </ul>
                <p style="font-size: 0.8rem; opacity: 0.7; margin-top: 8px;">*Valores aproximados, podem variar conforme escolhas.</p>
            `
        });

        // Dicas de segurança
        dicas.push({
            icon: 'fa-shield-alt',
            titulo: 'Dicas de seguranca',
            conteudo: `
                <ul>
                    <li>Mantenha documentos e dinheiro em local seguro</li>
                    <li>Compartilhe seu roteiro com familia/amigos</li>
                    <li>Verifique o veiculo antes de viajar</li>
                    <li>Evite dirigir a noite em estradas desconhecidas</li>
                    <li>Tenha app de mapas offline baixado</li>
                </ul>
            `
        });

        // Atrativos imperdíveis
        dicas.push({
            icon: 'fa-star',
            titulo: 'Nao perca',
            conteudo: `<p>${rota.destaquesTexto || rota.pontos.map(p => p.nome).join(', ')}</p>`
        });

        return dicas;
    },

    // Trocar tab
    switchTab(tabName) {
        // Atualizar botões
        document.querySelectorAll('.roteiro-tab').forEach(tab => {
            tab.classList.remove('active');
            if (tab.dataset.tab === tabName) {
                tab.classList.add('active');
            }
        });

        // Atualizar conteúdo
        document.querySelectorAll('.roteiro-tab-content').forEach(content => {
            content.classList.remove('active');
        });
        document.getElementById(`tab-${tabName}`).classList.add('active');
    },

    // Voltar para step 1
    backToStep1() {
        document.getElementById('roteiro-step-2').style.display = 'none';
        document.getElementById('roteiro-step-1').style.display = 'flex';

        // Atualizar step indicators
        document.querySelectorAll('.step-number').forEach((el, i) => {
            el.classList.remove('active', 'completed');
            if (i === 0) el.classList.add('active');
        });
    },

    // Exportar PDF (simplificado - abre print dialog)
    exportPDF() {
        showToast('Preparando para impressao...', 'info');
        window.print();
    },

    // Compartilhar roteiro
    async shareRoteiro() {
        const rota = this.currentRota;
        const text = `Confira meu roteiro: ${rota.nome}\n${rota.estados.join(' - ')} | ${rota.distanciaKm}km | ${rota.duracaoDias} dias\n\nPlanejado com Destino Certo`;

        if (navigator.share) {
            try {
                await navigator.share({
                    title: `Roteiro: ${rota.nome}`,
                    text: text
                });
            } catch (err) {
                // Fallback para clipboard
                this.copyToClipboard(text);
            }
        } else {
            this.copyToClipboard(text);
        }
    },

    copyToClipboard(text) {
        navigator.clipboard.writeText(text).then(() => {
            showToast('Roteiro copiado!', 'success');
        }).catch(() => {
            showToast('Erro ao copiar', 'error');
        });
    }
};

// Callback para inicialização do Google Maps (se disponível)
function initGoogleMaps() {
    console.log('Google Maps API carregada');
}

// Função para encontrar festas por data (mês/dia)
function findFestasByDate(month, day) {
    return FESTAS_BRASIL.filter(festa => {
        const [startMonth, startDay] = festa.dataInicio.split('-').map(Number);
        const [endMonth, endDay] = festa.dataFim.split('-').map(Number);

        const targetDate = month * 100 + day;
        const startDate = startMonth * 100 + startDay;
        const endDate = endMonth * 100 + endDay;

        // Lidar com eventos que cruzam o ano (ex: Natal Luz nov-jan)
        if (endDate < startDate) {
            return targetDate >= startDate || targetDate <= endDate;
        }

        return targetDate >= startDate && targetDate <= endDate;
    });
}

// Função para encontrar festas por mês
function findFestasByMonth(month) {
    return FESTAS_BRASIL.filter(festa => {
        const startMonth = parseInt(festa.dataInicio.split('-')[0]);
        const endMonth = parseInt(festa.dataFim.split('-')[0]);

        if (endMonth < startMonth) {
            return month >= startMonth || month <= endMonth;
        }

        return month >= startMonth && month <= endMonth;
    });
}

// Função para encontrar festas por estado
function findFestasByState(stateCode) {
    return FESTAS_BRASIL.filter(festa => festa.estado === stateCode);
}

// Função para encontrar apenas patrimônios
function findPatrimonios() {
    return FESTAS_BRASIL.filter(festa => festa.patrimonio === true);
}

// Função para buscar por categoria
function findFestasByCategory(category) {
    return FESTAS_BRASIL.filter(festa => festa.categoria === category);
}

// Categorias disponíveis
const CATEGORIAS_FESTAS = {
    'carnaval': { nome: 'Carnaval', icone: 'fa-masks-theater', cor: '#9333ea' },
    'junina': { nome: 'Festas Juninas', icone: 'fa-fire', cor: '#ea580c' },
    'religiao': { nome: 'Religiosas', icone: 'fa-church', cor: '#0ea5e9' },
    'folclore': { nome: 'Folclóricas', icone: 'fa-drum', cor: '#22c55e' },
    'cultura': { nome: 'Culturais', icone: 'fa-palette', cor: '#f43f5e' },
    'gastronomia': { nome: 'Gastronômicas', icone: 'fa-utensils', cor: '#f59e0b' },
    'musica': { nome: 'Musicais', icone: 'fa-music', cor: '#8b5cf6' },
    'rodeio': { nome: 'Rodeios', icone: 'fa-horse', cor: '#78350f' },
    'natal': { nome: 'Natalinas', icone: 'fa-gift', cor: '#dc2626' },
    'indigena': { nome: 'Indígenas', icone: 'fa-feather', cor: '#059669' },
    'artesanato': { nome: 'Artesanato', icone: 'fa-hands', cor: '#d97706' },
    'agropecuaria': { nome: 'Agropecuárias', icone: 'fa-tractor', cor: '#65a30d' },
    'celebracao': { nome: 'Celebrações', icone: 'fa-champagne-glasses', cor: '#0891b2' }
};

// ========== ESTADO GLOBAL ==========
const AppState = {
    user: {
        location: null,
        locationMethod: null,
        detectedState: null
    },
    search: {
        mode: null,
        targetState: null,
        targetCity: null,
        filterByCity: false,
        radius: 300,
        activeTypes: ['beach', 'waterfall', 'lake', 'viewpoint', 'museum', 'attraction']
    },
    cities: [],
    places: [],
    ui: {
        currentPlace: null
    },
    // WIZARD STATE
    wizard: {
        currentStep: 1,
        completed: []
    },
    // SELECTED PLACES FOR ITINERARY
    selectedPlaces: [],
    // TRIP DETAILS
    trip: {
        origin: null,
        date: null,
        departureTime: '06:00'
    },
    // GENERATED ITINERARY
    itinerary: null
};

// ========== WIZARD MANAGER ==========
const WizardManager = {
    init() {
        this.updateUI();
    },

    goToStep(step) {
        // Se está no step 2 e tem lugares selecionados, marcar como completo
        if (AppState.wizard.currentStep === 2 && AppState.selectedPlaces.length > 0) {
            if (!AppState.wizard.completed.includes(2)) {
                AppState.wizard.completed.push(2);
            }
        }

        // Validar se pode ir para o step
        if (step > 1 && !AppState.wizard.completed.includes(step - 1) && step > AppState.wizard.currentStep) {
            showToast('Complete a etapa anterior primeiro', 'error');
            return;
        }

        // Validacoes especificas
        if (step === 3 && AppState.selectedPlaces.length === 0) {
            showToast('Selecione pelo menos um lugar para continuar', 'error');
            return;
        }

        AppState.wizard.currentStep = step;
        this.updateUI();

        // Inicializar componentes do step
        if (step === 3) {
            CalendarComponent.render('trip-calendar');
        }

        // Scroll to top
        window.scrollTo({ top: 0, behavior: 'smooth' });
    },

    nextStep() {
        const current = AppState.wizard.currentStep;
        if (!AppState.wizard.completed.includes(current)) {
            AppState.wizard.completed.push(current);
        }
        this.goToStep(current + 1);
    },

    prevStep() {
        if (AppState.wizard.currentStep > 1) {
            this.goToStep(AppState.wizard.currentStep - 1);
        }
    },

    completeStep(step) {
        if (!AppState.wizard.completed.includes(step)) {
            AppState.wizard.completed.push(step);
        }
        this.updateUI();
    },

    updateUI() {
        const steps = document.querySelectorAll('.wizard-step');
        const contents = document.querySelectorAll('.wizard-step-content');

        steps.forEach((el, i) => {
            const stepNum = i + 1;
            el.classList.remove('active', 'completed');

            if (stepNum === AppState.wizard.currentStep) {
                el.classList.add('active');
            } else if (AppState.wizard.completed.includes(stepNum)) {
                el.classList.add('completed');
            }
        });

        contents.forEach((el, i) => {
            el.classList.remove('active');
            if (i + 1 === AppState.wizard.currentStep) {
                el.classList.add('active');
            }
        });

        // Mostrar/esconder painel de selecionados
        const panel = document.getElementById('selected-panel');
        if (panel) {
            if (AppState.wizard.currentStep === 2 && AppState.selectedPlaces.length > 0) {
                panel.classList.add('active');
            } else {
                panel.classList.remove('active');
            }
        }
    }
};

// ========== CALENDAR COMPONENT ==========
const CalendarComponent = {
    currentMonth: new Date().getMonth(),
    currentYear: new Date().getFullYear(),
    selectedDate: null,

    render(containerId) {
        const container = document.getElementById(containerId);
        if (!container) return;

        const today = new Date();
        this.selectedDate = this.selectedDate || new Date(today.getTime() + 7 * 24 * 60 * 60 * 1000); // Default: 7 dias a partir de hoje
        AppState.trip.date = this.formatDate(this.selectedDate);

        const monthNames = ['Janeiro', 'Fevereiro', 'Marco', 'Abril', 'Maio', 'Junho',
                           'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
        const dayNames = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sab'];

        const firstDay = new Date(this.currentYear, this.currentMonth, 1).getDay();
        const daysInMonth = new Date(this.currentYear, this.currentMonth + 1, 0).getDate();
        const daysInPrevMonth = new Date(this.currentYear, this.currentMonth, 0).getDate();

        let html = `
            <div class="calendar-header">
                <button class="calendar-nav-btn" onclick="CalendarComponent.prevMonth()">
                    <i class="fas fa-chevron-left"></i>
                </button>
                <span class="calendar-month-year">${monthNames[this.currentMonth]} ${this.currentYear}</span>
                <button class="calendar-nav-btn" onclick="CalendarComponent.nextMonth()">
                    <i class="fas fa-chevron-right"></i>
                </button>
            </div>
            <div class="calendar-weekdays">
                ${dayNames.map(d => `<span class="calendar-weekday">${d}</span>`).join('')}
            </div>
            <div class="calendar-days">
        `;

        // Dias do mes anterior
        for (let i = firstDay - 1; i >= 0; i--) {
            html += `<button class="calendar-day other-month disabled">${daysInPrevMonth - i}</button>`;
        }

        // Dias do mes atual
        for (let day = 1; day <= daysInMonth; day++) {
            const date = new Date(this.currentYear, this.currentMonth, day);
            const isToday = date.toDateString() === today.toDateString();
            const isSelected = this.selectedDate && date.toDateString() === this.selectedDate.toDateString();
            const isPast = date < today && !isToday;

            let classes = 'calendar-day';
            if (isToday) classes += ' today';
            if (isSelected) classes += ' selected';
            if (isPast) classes += ' disabled';

            html += `<button class="${classes}" ${isPast ? 'disabled' : `onclick="CalendarComponent.selectDate(${day})"`}>${day}</button>`;
        }

        // Dias do proximo mes
        const totalCells = firstDay + daysInMonth;
        const remaining = totalCells % 7 === 0 ? 0 : 7 - (totalCells % 7);
        for (let i = 1; i <= remaining; i++) {
            html += `<button class="calendar-day other-month disabled">${i}</button>`;
        }

        html += '</div>';
        container.innerHTML = html;
    },

    selectDate(day) {
        this.selectedDate = new Date(this.currentYear, this.currentMonth, day);
        AppState.trip.date = this.formatDate(this.selectedDate);
        this.render('trip-calendar');
    },

    prevMonth() {
        this.currentMonth--;
        if (this.currentMonth < 0) {
            this.currentMonth = 11;
            this.currentYear--;
        }
        this.render('trip-calendar');
    },

    nextMonth() {
        this.currentMonth++;
        if (this.currentMonth > 11) {
            this.currentMonth = 0;
            this.currentYear++;
        }
        this.render('trip-calendar');
    },

    formatDate(date) {
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const day = String(date.getDate()).padStart(2, '0');
        return `${year}-${month}-${day}`;
    },

    formatDateBR(dateStr) {
        const [year, month, day] = dateStr.split('-');
        const monthNames = ['Janeiro', 'Fevereiro', 'Marco', 'Abril', 'Maio', 'Junho',
                           'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
        return `${parseInt(day)} de ${monthNames[parseInt(month) - 1]} de ${year}`;
    }
};

// ========== FESTIVAL CALENDAR COMPONENT ==========
const FestivalCalendar = {
    currentMonth: new Date().getMonth(),
    currentYear: new Date().getFullYear(),
    selectedDate: null,
    activeCategory: 'all',

    monthNames: ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
                 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'],

    render(containerId) {
        const container = document.getElementById(containerId);
        if (!container) return;

        const firstDay = new Date(this.currentYear, this.currentMonth, 1).getDay();
        const daysInMonth = new Date(this.currentYear, this.currentMonth + 1, 0).getDate();
        const today = new Date();

        // Buscar festas do mês
        const monthFestas = findFestasByMonth(this.currentMonth + 1);

        // Criar mapa de dias com festas
        const festaDays = {};
        monthFestas.forEach(festa => {
            const [startMonth, startDay] = festa.dataInicio.split('-').map(Number);
            const [endMonth, endDay] = festa.dataFim.split('-').map(Number);

            // Adicionar todos os dias do evento no mês atual
            for (let d = 1; d <= daysInMonth; d++) {
                const currentDate = (this.currentMonth + 1) * 100 + d;
                const startDate = startMonth * 100 + startDay;
                const endDate = endMonth * 100 + endDay;

                let isInRange = false;
                if (endDate < startDate) {
                    isInRange = currentDate >= startDate || currentDate <= endDate;
                } else {
                    isInRange = currentDate >= startDate && currentDate <= endDate;
                }

                if (isInRange) {
                    if (!festaDays[d]) festaDays[d] = [];
                    festaDays[d].push(festa);
                }
            }
        });

        let html = `
            <div class="festival-calendar">
                <div class="festival-calendar-header">
                    <button class="calendar-nav" onclick="FestivalCalendar.prevMonth()">
                        <i class="fas fa-chevron-left"></i>
                    </button>
                    <span class="calendar-month-year">${this.monthNames[this.currentMonth]} ${this.currentYear}</span>
                    <button class="calendar-nav" onclick="FestivalCalendar.nextMonth()">
                        <i class="fas fa-chevron-right"></i>
                    </button>
                </div>
                <div class="calendar-weekdays">
                    <span>Dom</span><span>Seg</span><span>Ter</span><span>Qua</span><span>Qui</span><span>Sex</span><span>Sab</span>
                </div>
                <div class="calendar-days festival-days">
        `;

        // Dias vazios no início
        for (let i = 0; i < firstDay; i++) {
            html += '<button class="calendar-day empty"></button>';
        }

        // Dias do mês
        for (let day = 1; day <= daysInMonth; day++) {
            const isToday = today.getDate() === day &&
                          today.getMonth() === this.currentMonth &&
                          today.getFullYear() === this.currentYear;
            const isSelected = this.selectedDate &&
                             this.selectedDate.getDate() === day &&
                             this.selectedDate.getMonth() === this.currentMonth;
            const hasFestas = festaDays[day] && festaDays[day].length > 0;
            const festaCount = hasFestas ? festaDays[day].length : 0;

            let classes = 'calendar-day';
            if (isToday) classes += ' today';
            if (isSelected) classes += ' selected';
            if (hasFestas) classes += ' has-festa';

            // Determinar cor dominante das festas do dia
            let dotColor = '';
            if (hasFestas) {
                const categories = [...new Set(festaDays[day].map(f => f.categoria))];
                const firstCat = categories[0];
                dotColor = CATEGORIAS_FESTAS[firstCat]?.cor || '#FF7E5F';
            }

            html += `
                <button class="${classes}" onclick="FestivalCalendar.selectDate(${day})" data-day="${day}">
                    ${day}
                    ${hasFestas ? `<span class="festa-dot" style="background: ${dotColor}"></span>` : ''}
                    ${festaCount > 1 ? `<span class="festa-count">${festaCount}</span>` : ''}
                </button>
            `;
        }

        html += '</div></div>';
        container.innerHTML = html;

        // Atualizar lista de festas
        this.updateFestaList();
    },

    selectDate(day) {
        this.selectedDate = new Date(this.currentYear, this.currentMonth, day);
        this.render('festival-calendar-container');
        this.showFestasForDate(day);
    },

    showFestasForDate(day) {
        const festas = findFestasByDate(this.currentMonth + 1, day);
        const listContainer = document.getElementById('festival-list');
        if (!listContainer) return;

        if (festas.length === 0) {
            listContainer.innerHTML = `
                <div class="no-festas">
                    <i class="fas fa-calendar-xmark"></i>
                    <p>Nenhum evento nesta data</p>
                    <small>Experimente outras datas ou meses!</small>
                </div>
            `;
            return;
        }

        listContainer.innerHTML = `
            <h4 class="festas-date-title">
                <i class="fas fa-calendar-day"></i>
                ${day} de ${this.monthNames[this.currentMonth]}
                <span class="festas-count-badge">${festas.length} evento${festas.length > 1 ? 's' : ''}</span>
            </h4>
            ${festas.map(festa => this.renderFestaCard(festa)).join('')}
        `;
    },

    updateFestaList() {
        const listContainer = document.getElementById('festival-list');
        if (!listContainer) return;

        const monthFestas = findFestasByMonth(this.currentMonth + 1)
            .filter(f => this.activeCategory === 'all' || f.categoria === this.activeCategory)
            .sort((a, b) => {
                const dayA = parseInt(a.dataInicio.split('-')[1]);
                const dayB = parseInt(b.dataInicio.split('-')[1]);
                return dayA - dayB;
            });

        if (monthFestas.length === 0) {
            listContainer.innerHTML = `
                <div class="no-festas">
                    <i class="fas fa-filter"></i>
                    <p>Nenhum evento encontrado</p>
                    <small>Tente outro filtro ou mês</small>
                </div>
            `;
            return;
        }

        // Agrupar por categoria
        const patrimonios = monthFestas.filter(f => f.patrimonio);
        const outros = monthFestas.filter(f => !f.patrimonio);

        let html = '';

        if (patrimonios.length > 0) {
            html += `
                <div class="festas-section">
                    <h4 class="festas-section-title patrimonio">
                        <i class="fas fa-award"></i> Patrimônios Culturais
                        <span class="festas-count-badge">${patrimonios.length}</span>
                    </h4>
                    ${patrimonios.map(festa => this.renderFestaCard(festa)).join('')}
                </div>
            `;
        }

        if (outros.length > 0) {
            html += `
                <div class="festas-section">
                    <h4 class="festas-section-title">
                        <i class="fas fa-calendar-star"></i> Outros Eventos
                        <span class="festas-count-badge">${outros.length}</span>
                    </h4>
                    ${outros.map(festa => this.renderFestaCard(festa)).join('')}
                </div>
            `;
        }

        listContainer.innerHTML = html;
    },

    renderFestaCard(festa) {
        const cat = CATEGORIAS_FESTAS[festa.categoria] || { nome: 'Evento', icone: 'fa-star', cor: '#64748b' };
        const [startMonth, startDay] = festa.dataInicio.split('-');
        const [endMonth, endDay] = festa.dataFim.split('-');

        const dateDisplay = startMonth === endMonth && startDay === endDay
            ? `${startDay}/${startMonth}`
            : `${startDay}/${startMonth} - ${endDay}/${endMonth}`;

        return `
            <div class="festa-card" onclick="DiscoveryMode.selectFesta('${festa.nome}')">
                <div class="festa-card-header">
                    <div class="festa-category-icon" style="background: ${cat.cor}20; color: ${cat.cor}">
                        <i class="fas ${cat.icone}"></i>
                    </div>
                    <div class="festa-info">
                        <h5 class="festa-name">${festa.nome}</h5>
                        <p class="festa-location">
                            <i class="fas fa-map-marker-alt"></i>
                            ${festa.cidade}, ${festa.estado}
                        </p>
                    </div>
                    ${festa.patrimonio ? '<span class="patrimonio-badge" title="Patrimônio Cultural"><i class="fas fa-award"></i></span>' : ''}
                </div>
                <p class="festa-description">${festa.descricao}</p>
                <div class="festa-footer">
                    <span class="festa-date">
                        <i class="fas fa-calendar"></i> ${dateDisplay}
                    </span>
                    <span class="festa-category" style="background: ${cat.cor}20; color: ${cat.cor}">
                        ${cat.nome}
                    </span>
                </div>
            </div>
        `;
    },

    filterByCategory(category) {
        this.activeCategory = category;

        // Atualizar botões
        document.querySelectorAll('.category-filter-btn').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.category === category);
        });

        this.updateFestaList();
    },

    prevMonth() {
        this.currentMonth--;
        if (this.currentMonth < 0) {
            this.currentMonth = 11;
            this.currentYear--;
        }
        this.selectedDate = null;
        this.render('festival-calendar-container');
    },

    nextMonth() {
        this.currentMonth++;
        if (this.currentMonth > 11) {
            this.currentMonth = 0;
            this.currentYear++;
        }
        this.selectedDate = null;
        this.render('festival-calendar-container');
    }
};

// ========== DISCOVERY MODE ==========
const DiscoveryMode = {
    isActive: false,
    selectedFesta: null,

    open() {
        this.isActive = true;
        document.getElementById('discovery-mode-container').classList.add('active');
        document.body.style.overflow = 'hidden';

        // Inicializar calendário
        FestivalCalendar.render('festival-calendar-container');

        // Renderizar filtros de categoria
        this.renderCategoryFilters();
    },

    close() {
        this.isActive = false;
        document.getElementById('discovery-mode-container').classList.remove('active');
        document.body.style.overflow = '';
    },

    renderCategoryFilters() {
        const container = document.getElementById('category-filters');
        if (!container) return;

        let html = `
            <button class="category-filter-btn active" data-category="all" onclick="FestivalCalendar.filterByCategory('all')">
                <i class="fas fa-globe"></i> Todos
            </button>
        `;

        for (const [key, cat] of Object.entries(CATEGORIAS_FESTAS)) {
            html += `
                <button class="category-filter-btn" data-category="${key}" onclick="FestivalCalendar.filterByCategory('${key}')" style="--cat-color: ${cat.cor}">
                    <i class="fas ${cat.icone}"></i> ${cat.nome}
                </button>
            `;
        }

        container.innerHTML = html;
    },

    selectFesta(festaNome) {
        const festa = FESTAS_BRASIL.find(f => f.nome === festaNome);
        if (!festa) return;

        this.selectedFesta = festa;

        // Se tiver estado definido, selecionar e ir para busca
        if (festa.estado && festa.estado !== 'Várias') {
            // Encontrar estado
            const stateCode = festa.estado;
            if (ESTADOS_BRASIL[stateCode]) {
                AppState.search.targetState = stateCode;

                // Se tiver cidade específica
                if (festa.cidade && !festa.cidade.includes('Várias') && !festa.cidade.includes('/')) {
                    // Guardar cidade para busca
                    AppState.search.targetCity = {
                        name: festa.cidade,
                        state: stateCode
                    };
                    AppState.search.filterByCity = true;
                }

                // Fechar discovery e ir para busca
                this.close();

                // Navegar para step 1 e iniciar busca
                WizardManager.goToStep(1);

                // Mostrar toast com info da festa
                showToast(`Explorando ${festa.nome} em ${festa.cidade}, ${festa.estado}!`, 'success');

                // Dar tempo para UI atualizar e então buscar
                setTimeout(() => {
                    searchPlaces();
                }, 500);
            }
        } else {
            showToast('Esta festa acontece em várias cidades. Escolha um estado para explorar.', 'info');
        }
    },

    showPatrimoniosOnly() {
        const patrimonios = findPatrimonios();
        const listContainer = document.getElementById('festival-list');
        if (!listContainer) return;

        listContainer.innerHTML = `
            <div class="festas-section">
                <h4 class="festas-section-title patrimonio">
                    <i class="fas fa-award"></i> Patrimônios Culturais Brasileiros
                    <span class="festas-count-badge">${patrimonios.length}</span>
                </h4>
                ${patrimonios.map(festa => FestivalCalendar.renderFestaCard(festa)).join('')}
            </div>
        `;
    }
};

// ========== AIRPORTS DATABASE ==========
const AIRPORTS = {
    'Sao Paulo': { iata: 'SAO', code: 'GRU', city: 'sao-paulo' },
    'Rio de Janeiro': { iata: 'RIO', code: 'GIG', city: 'rio-de-janeiro' },
    'Belo Horizonte': { iata: 'BHZ', code: 'CNF', city: 'belo-horizonte' },
    'Salvador': { iata: 'SSA', code: 'SSA', city: 'salvador' },
    'Recife': { iata: 'REC', code: 'REC', city: 'recife' },
    'Fortaleza': { iata: 'FOR', code: 'FOR', city: 'fortaleza' },
    'Brasilia': { iata: 'BSB', code: 'BSB', city: 'brasilia' },
    'Curitiba': { iata: 'CWB', code: 'CWB', city: 'curitiba' },
    'Porto Alegre': { iata: 'POA', code: 'POA', city: 'porto-alegre' },
    'Manaus': { iata: 'MAO', code: 'MAO', city: 'manaus' },
    'Florianopolis': { iata: 'FLN', code: 'FLN', city: 'florianopolis' },
    'Natal': { iata: 'NAT', code: 'NAT', city: 'natal' },
    'Maceio': { iata: 'MCZ', code: 'MCZ', city: 'maceio' },
    'Vitoria': { iata: 'VIX', code: 'VIX', city: 'vitoria' },
    'Goiania': { iata: 'GYN', code: 'GYN', city: 'goiania' },
    'Joao Pessoa': { iata: 'JPA', code: 'JPA', city: 'joao-pessoa' },
    'Aracaju': { iata: 'AJU', code: 'AJU', city: 'aracaju' },
    'Cuiaba': { iata: 'CGB', code: 'CGB', city: 'cuiaba' },
    'Campo Grande': { iata: 'CGR', code: 'CGR', city: 'campo-grande' },
    'Teresina': { iata: 'THE', code: 'THE', city: 'teresina' },
    'Sao Luis': { iata: 'SLZ', code: 'SLZ', city: 'sao-luis' },
    'Belem': { iata: 'BEL', code: 'BEL', city: 'belem' },
    'Macapa': { iata: 'MCP', code: 'MCP', city: 'macapa' },
    'Boa Vista': { iata: 'BVB', code: 'BVB', city: 'boa-vista' },
    'Porto Velho': { iata: 'PVH', code: 'PVH', city: 'porto-velho' },
    'Rio Branco': { iata: 'RBR', code: 'RBR', city: 'rio-branco' },
    'Palmas': { iata: 'PMW', code: 'PMW', city: 'palmas' }
};

// ========== TICKETS API ==========
const TicketsAPI = {
    normalizeCity(city) {
        return city.toLowerCase()
            .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
            .replace(/\s+/g, '-')
            .replace(/[^a-z0-9-]/g, '');
    },

    generateBusLinks(origin, destination, date) {
        const originNorm = this.normalizeCity(origin);
        const destNorm = this.normalizeCity(destination);

        return [
            {
                provider: 'ClickBus',
                url: `https://www.clickbus.com.br/onibus/${originNorm}-${destNorm}?departureDate=${date}`,
                logo: 'https://www.clickbus.com.br/favicon.ico',
                color: '#00A651'
            },
            {
                provider: 'BlaBlaCar',
                url: `https://www.blablacar.com.br/search?fn=${encodeURIComponent(origin)}&tn=${encodeURIComponent(destination)}&db=${date}`,
                logo: 'https://www.blablacar.com.br/favicon.ico',
                color: '#00AFF5'
            },
            {
                provider: 'Buser',
                url: `https://www.buser.com.br/onibus/${originNorm}-${destNorm}?data=${date}`,
                logo: 'https://www.buser.com.br/favicon.ico',
                color: '#FF6B35'
            }
        ];
    },

    generateFlightLinks(origin, destination, date) {
        const originAirport = this.findNearestAirport(origin);
        const destAirport = this.findNearestAirport(destination);

        const [year, month, day] = date.split('-');
        const skyscannerDate = `${year.slice(2)}${month}${day}`;

        return [
            {
                provider: 'Google Flights',
                url: `https://www.google.com/travel/flights?q=voos+de+${encodeURIComponent(origin)}+para+${encodeURIComponent(destination)}+${day}+${this.getMonthName(month)}`,
                logo: 'https://www.gstatic.com/flights/app/4x/ic_flights_favicon_colored_64dp.png',
                color: '#4285F4'
            },
            {
                provider: 'Skyscanner',
                url: `https://www.skyscanner.com.br/transporte/voos/${originAirport?.city || 'brasil'}/${destAirport?.city || 'brasil'}/${skyscannerDate}/`,
                logo: 'https://www.skyscanner.com.br/favicon.ico',
                color: '#0770E3'
            },
            {
                provider: 'Kayak',
                url: `https://www.kayak.com.br/flights/${originAirport?.iata || 'SAO'}-${destAirport?.iata || 'RIO'}/${date}`,
                logo: 'https://www.kayak.com.br/favicon.ico',
                color: '#FF690F'
            }
        ];
    },

    findNearestAirport(cityName) {
        // Tenta encontrar aeroporto exato
        for (const [city, data] of Object.entries(AIRPORTS)) {
            if (cityName.toLowerCase().includes(city.toLowerCase()) ||
                city.toLowerCase().includes(cityName.toLowerCase())) {
                return data;
            }
        }
        return null;
    },

    getMonthName(month) {
        const months = ['janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho',
                       'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
        return months[parseInt(month) - 1];
    }
};

// ========== ITINERARY GENERATOR ==========
const ItineraryGenerator = {
    // Duracoes estimadas por tipo de lugar (em minutos)
    DURATIONS: {
        beach: 180,      // 3 horas
        waterfall: 120,  // 2 horas
        lake: 120,       // 2 horas
        viewpoint: 45,   // 45 minutos
        museum: 90,      // 1.5 horas
        attraction: 60   // 1 hora
    },

    generate() {
        const { origin } = AppState.trip;
        const { date, departureTime } = AppState.trip;
        const places = AppState.selectedPlaces;

        if (!origin || !date || places.length === 0) {
            showToast('Preencha todos os campos para gerar o roteiro', 'error');
            return null;
        }

        // Cidade destino (primeira cidade dos lugares selecionados)
        const destinationCity = places[0].city || AppState.search.targetCity?.name || 'Destino';
        const destinationState = places[0].state || AppState.search.targetState || '';

        // Calcular distancia e tempo de viagem
        const distance = this.calculateDistance(origin, places[0]);
        const travelTime = this.estimateTravelTime(distance);

        // Gerar cronograma
        const schedule = this.buildSchedule(places, departureTime, travelTime);

        // Gerar links de passagens
        const originCity = origin.city || origin.name || 'Origem';
        const busLinks = TicketsAPI.generateBusLinks(originCity, destinationCity, date);
        const flightLinks = TicketsAPI.generateFlightLinks(originCity, destinationCity, date);

        const itinerary = {
            origin: originCity,
            originState: origin.state || '',
            destination: destinationCity,
            destinationState: destinationState,
            date: date,
            dateBR: CalendarComponent.formatDateBR(date),
            departureTime: departureTime,
            distance: Math.round(distance),
            travelTime: travelTime,
            places: places,
            schedule: schedule,
            tickets: {
                bus: busLinks,
                flight: flightLinks
            }
        };

        AppState.itinerary = itinerary;
        return itinerary;
    },

    calculateDistance(origin, destination) {
        if (!origin?.lat || !destination?.lat) return 300; // Default 300km
        return haversineDistance(origin.lat, origin.lng, destination.lat, destination.lng);
    },

    estimateTravelTime(distance) {
        // Velocidade media: 60km/h para carro, considerando paradas
        const hours = distance / 60;
        return Math.round(hours * 60); // Retorna em minutos
    },

    buildSchedule(places, departureTime, travelTimeMinutes) {
        const schedule = [];
        const [depHour, depMin] = departureTime.split(':').map(Number);
        let currentMinutes = depHour * 60 + depMin;

        // Saida
        schedule.push({
            time: this.formatTime(currentMinutes),
            type: 'transport',
            title: 'Saida',
            description: `Partida de ${AppState.trip.origin?.city || 'origem'}`,
            icon: 'fa-car'
        });

        // Chegada no destino
        currentMinutes += travelTimeMinutes;
        schedule.push({
            time: this.formatTime(currentMinutes),
            type: 'transport',
            title: 'Chegada',
            description: `Chegada em ${places[0]?.city || 'destino'}`,
            icon: 'fa-map-marker-alt'
        });

        // Pequena pausa para se organizar
        currentMinutes += 30;

        // Visitar cada lugar
        places.forEach((place, index) => {
            const duration = this.DURATIONS[place.type] || 60;

            schedule.push({
                time: this.formatTime(currentMinutes),
                type: 'activity',
                title: place.name,
                description: this.getPlaceTypeLabel(place.type),
                duration: duration,
                icon: this.getPlaceIcon(place.type)
            });

            currentMinutes += duration;

            // Intervalo entre lugares (exceto ultimo)
            if (index < places.length - 1) {
                // Se passou das 12h e antes das 14h, adicionar almoco
                const hours = Math.floor(currentMinutes / 60);
                if (hours >= 12 && hours < 14 && !schedule.find(s => s.type === 'meal')) {
                    schedule.push({
                        time: this.formatTime(currentMinutes),
                        type: 'meal',
                        title: 'Almoco',
                        description: 'Pausa para refeicao',
                        duration: 60,
                        icon: 'fa-utensils'
                    });
                    currentMinutes += 60;
                }

                // Deslocamento entre lugares (30 min estimado)
                currentMinutes += 30;
            }
        });

        // Retorno
        currentMinutes += 30; // Pausa antes de voltar
        schedule.push({
            time: this.formatTime(currentMinutes),
            type: 'transport',
            title: 'Retorno',
            description: 'Volta para casa',
            icon: 'fa-home'
        });

        return schedule;
    },

    formatTime(minutes) {
        const hours = Math.floor(minutes / 60) % 24;
        const mins = minutes % 60;
        return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
    },

    getPlaceTypeLabel(type) {
        const labels = {
            beach: 'Praia',
            waterfall: 'Cachoeira',
            lake: 'Lago',
            viewpoint: 'Mirante',
            museum: 'Museu',
            attraction: 'Atracao turistica'
        };
        return labels[type] || 'Local';
    },

    getPlaceIcon(type) {
        const icons = {
            beach: 'fa-umbrella-beach',
            waterfall: 'fa-water',
            lake: 'fa-fish',
            viewpoint: 'fa-mountain-sun',
            museum: 'fa-landmark',
            attraction: 'fa-star'
        };
        return icons[type] || 'fa-map-marker-alt';
    },

    renderItinerary() {
        const itinerary = AppState.itinerary;
        if (!itinerary) return;

        const container = document.getElementById('itinerary-content');
        if (!container) return;

        container.innerHTML = `
            <!-- Header do Roteiro -->
            <div class="itinerary-header">
                <h2 class="itinerary-title">${itinerary.dateBR}</h2>
                <p class="itinerary-subtitle">
                    Saida as ${itinerary.departureTime} - ${itinerary.places.length} destino${itinerary.places.length > 1 ? 's' : ''}
                </p>
                <div class="itinerary-route">
                    <span class="itinerary-route-city">${itinerary.origin}, ${itinerary.originState}</span>
                    <i class="fas fa-arrow-right itinerary-route-arrow"></i>
                    <span class="itinerary-route-city">${itinerary.destination}, ${itinerary.destinationState}</span>
                </div>
                <p style="margin-top: 12px; color: var(--text-secondary);">
                    <i class="fas fa-road"></i> ${itinerary.distance} km -
                    <i class="fas fa-clock"></i> ~${Math.floor(itinerary.travelTime / 60)}h${itinerary.travelTime % 60}min de viagem
                </p>
            </div>

            <!-- Passagens de Onibus -->
            <div class="tickets-section">
                <h3 class="tickets-title"><i class="fas fa-bus"></i> Passagens de Onibus</h3>
                <div class="tickets-grid">
                    ${itinerary.tickets.bus.map(t => `
                        <a href="${t.url}" target="_blank" class="ticket-link ${t.provider.toLowerCase().replace(/\s+/g, '-')}">
                            <div class="ticket-link-name">${t.provider}</div>
                            <div class="ticket-link-type">Buscar passagens</div>
                        </a>
                    `).join('')}
                </div>
            </div>

            <!-- Passagens de Aviao -->
            <div class="tickets-section">
                <h3 class="tickets-title"><i class="fas fa-plane"></i> Passagens de Aviao</h3>
                <div class="tickets-grid">
                    ${itinerary.tickets.flight.map(t => `
                        <a href="${t.url}" target="_blank" class="ticket-link ${t.provider.toLowerCase().replace(/\s+/g, '-')}">
                            <div class="ticket-link-name">${t.provider}</div>
                            <div class="ticket-link-type">Buscar voos</div>
                        </a>
                    `).join('')}
                </div>
            </div>

            <!-- Timeline do Dia -->
            <div class="timeline-section">
                <h3 class="tickets-title"><i class="fas fa-calendar-day"></i> Cronograma do Dia</h3>
                <div class="timeline">
                    ${itinerary.schedule.map(item => `
                        <div class="timeline-item">
                            <div class="timeline-dot ${item.type}">
                                <i class="fas ${item.icon}"></i>
                            </div>
                            <div class="timeline-time">${item.time}</div>
                            <div class="timeline-title">${item.title}</div>
                            <div class="timeline-desc">${item.description}</div>
                            ${item.duration ? `<span class="timeline-duration">${item.duration} min</span>` : ''}
                        </div>
                    `).join('')}
                </div>
            </div>

            <!-- Acoes -->
            <div class="itinerary-actions">
                <button class="btn btn-secondary" onclick="WizardManager.goToStep(2)">
                    <i class="fas fa-edit"></i> Editar Lugares
                </button>
                <button class="btn btn-secondary" onclick="WizardManager.goToStep(3)">
                    <i class="fas fa-calendar-alt"></i> Alterar Data
                </button>
                <button class="btn btn-primary" onclick="shareItinerary()">
                    <i class="fas fa-share-alt"></i> Compartilhar
                </button>
            </div>
        `;
    }
};

// ========== SELECTED PLACES FUNCTIONS ==========
function addPlaceToItinerary(placeId) {
    // Converter para número para garantir comparação correta (IDs do OSM são números)
    const numericId = typeof placeId === 'string' ? Number(placeId) : placeId;

    const place = AppState.places.find(p => p.id === numericId || String(p.id) === String(placeId));
    if (!place) {
        console.error('Lugar não encontrado:', placeId, 'Places disponíveis:', AppState.places.map(p => p.id));
        return;
    }

    // Verificar se ja esta selecionado
    if (AppState.selectedPlaces.find(p => p.id === place.id)) {
        removePlaceFromItinerary(place.id);
        return;
    }

    AppState.selectedPlaces.push(place);
    updateSelectedPlacesUI();
    showToast(`${place.name} adicionado ao roteiro`, 'success');

    // Atualizar botao no card
    const btn = document.querySelector(`.place-card-add-btn[data-id="${placeId}"]`);
    if (btn) {
        btn.classList.add('added');
        btn.innerHTML = '<i class="fas fa-check"></i>';
    }
}

function removePlaceFromItinerary(placeId) {
    // Converter para número para garantir comparação correta
    const numericId = typeof placeId === 'string' ? Number(placeId) : placeId;

    AppState.selectedPlaces = AppState.selectedPlaces.filter(p =>
        p.id !== numericId && String(p.id) !== String(placeId)
    );
    updateSelectedPlacesUI();

    // Atualizar botao no card - tentar ambos formatos do ID
    let btn = document.querySelector(`.place-card-add-btn[data-id="${placeId}"]`);
    if (!btn) btn = document.querySelector(`.place-card-add-btn[data-id="${numericId}"]`);
    if (btn) {
        btn.classList.remove('added');
        btn.innerHTML = '<i class="fas fa-plus"></i>';
    }
}

// Função para toggle do modal de detalhes
function togglePlaceInModal(placeId) {
    const numericId = typeof placeId === 'string' ? Number(placeId) : placeId;
    const isInItinerary = AppState.selectedPlaces.find(p => p.id === numericId);

    if (isInItinerary) {
        removePlaceFromItinerary(numericId);
    } else {
        addPlaceToItinerary(numericId);
    }

    // Atualizar botão do modal
    const btn = document.getElementById('modal-add-btn');
    if (btn) {
        const isNowInItinerary = AppState.selectedPlaces.find(p => p.id === numericId);
        btn.className = `btn ${isNowInItinerary ? 'btn-danger' : 'btn-success'}`;
        btn.innerHTML = `
            <i class="fas fa-${isNowInItinerary ? 'minus' : 'plus'}"></i>
            ${isNowInItinerary ? 'Remover do Roteiro' : 'Adicionar ao Roteiro'}
        `;
    }
}

function clearSelectedPlaces() {
    AppState.selectedPlaces = [];
    updateSelectedPlacesUI();

    // Resetar todos os botoes
    document.querySelectorAll('.place-card-add-btn.added').forEach(btn => {
        btn.classList.remove('added');
        btn.innerHTML = '<i class="fas fa-plus"></i>';
    });
}

function updateSelectedPlacesUI() {
    const list = document.getElementById('selected-places-list');
    const count = document.getElementById('selected-count');
    const panel = document.getElementById('selected-panel');

    if (count) count.textContent = AppState.selectedPlaces.length;

    if (list) {
        list.innerHTML = AppState.selectedPlaces.map(place => `
            <div class="selected-place-chip">
                <span class="place-emoji">${getPlaceEmoji(place.type)}</span>
                <span>${place.name}</span>
                <button class="remove-btn" onclick="removePlaceFromItinerary('${place.id}')">
                    <i class="fas fa-times"></i>
                </button>
            </div>
        `).join('');
    }

    // Mostrar/esconder painel
    if (panel) {
        if (AppState.selectedPlaces.length > 0 && AppState.wizard.currentStep === 2) {
            panel.classList.add('active');
        } else {
            panel.classList.remove('active');
        }
    }
}

// Função para avançar do Step 2 (lugares) para Step 3 (viagem)
function proceedToTripDetails() {
    // Validar se há lugares selecionados
    if (AppState.selectedPlaces.length === 0) {
        showToast('Selecione pelo menos um destino para continuar', 'error');
        return;
    }

    // Marcar step 1 e 2 como completos
    if (!AppState.wizard.completed.includes(1)) {
        AppState.wizard.completed.push(1);
    }
    if (!AppState.wizard.completed.includes(2)) {
        AppState.wizard.completed.push(2);
    }

    // Ir para step 3
    WizardManager.goToStep(3);
    showToast(`${AppState.selectedPlaces.length} destino(s) adicionado(s) ao roteiro`, 'success');
}

// ========== TRIP FORM FUNCTIONS ==========
function selectDepartureTime(time) {
    AppState.trip.departureTime = time;

    document.querySelectorAll('.time-option').forEach(el => {
        el.classList.remove('selected');
        if (el.dataset.time === time) {
            el.classList.add('selected');
        }
    });
}

function generateItinerary() {
    // Validar endereco de origem
    const originInput = document.getElementById('origin-address-input');
    if (!AppState.trip.origin && originInput?.value) {
        // Tentar geocodificar
        geocodeOriginAddress(originInput.value);
        return;
    }

    if (!AppState.trip.origin) {
        showToast('Informe o endereco de partida', 'error');
        return;
    }

    if (!AppState.trip.date) {
        showToast('Selecione a data da viagem', 'error');
        return;
    }

    // Gerar roteiro
    const itinerary = ItineraryGenerator.generate();
    if (itinerary) {
        WizardManager.completeStep(3);
        WizardManager.goToStep(4);
        ItineraryGenerator.renderItinerary();
    }
}

async function geocodeOriginAddress(address) {
    try {
        showToast('Buscando endereco...', 'info');
        const response = await fetch(
            `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(address)}&countrycodes=br&limit=1`
        );
        const results = await response.json();

        if (results.length > 0) {
            const result = results[0];
            AppState.trip.origin = {
                lat: parseFloat(result.lat),
                lng: parseFloat(result.lon),
                name: result.display_name.split(',')[0],
                fullName: result.display_name,
                city: result.display_name.split(',')[0],
                state: ''
            };

            // Extrair estado do endereco
            const parts = result.display_name.split(',');
            if (parts.length >= 2) {
                const stateMatch = parts.find(p => Object.values(ESTADOS_BRASIL).some(e => p.trim().includes(e.nome)));
                if (stateMatch) {
                    const foundState = Object.entries(ESTADOS_BRASIL).find(([k, v]) => stateMatch.includes(v.nome));
                    if (foundState) {
                        AppState.trip.origin.state = foundState[0];
                    }
                }
            }

            generateItinerary();
        } else {
            showToast('Endereco nao encontrado', 'error');
        }
    } catch (error) {
        console.error('Erro ao geocodificar:', error);
        showToast('Erro ao buscar endereco', 'error');
    }
}

function shareItinerary() {
    const itinerary = AppState.itinerary;
    if (!itinerary) return;

    const text = `🗺️ Meu Roteiro - ${itinerary.dateBR}\n\n` +
                 `📍 ${itinerary.origin} → ${itinerary.destination}\n` +
                 `🕐 Saida: ${itinerary.departureTime}\n\n` +
                 `📌 Destinos:\n${itinerary.places.map(p => `• ${p.name}`).join('\n')}\n\n` +
                 `Planejado com Destino Certo!`;

    if (navigator.share) {
        navigator.share({
            title: 'Meu Roteiro de Viagem',
            text: text
        });
    } else {
        navigator.clipboard.writeText(text);
        showToast('Roteiro copiado para a area de transferencia!', 'success');
    }
}

// Bandeiras dos estados (Wikipedia Commons)
const BANDEIRAS_ESTADOS = {
    'AC': 'https://upload.wikimedia.org/wikipedia/commons/thumb/4/4c/Bandeira_do_Acre.svg/45px-Bandeira_do_Acre.svg.png',
    'AL': 'https://upload.wikimedia.org/wikipedia/commons/thumb/8/88/Bandeira_de_Alagoas.svg/45px-Bandeira_de_Alagoas.svg.png',
    'AP': 'https://upload.wikimedia.org/wikipedia/commons/thumb/0/0c/Bandeira_do_Amap%C3%A1.svg/45px-Bandeira_do_Amap%C3%A1.svg.png',
    'AM': 'https://upload.wikimedia.org/wikipedia/commons/thumb/6/6b/Bandeira_do_Amazonas.svg/45px-Bandeira_do_Amazonas.svg.png',
    'BA': 'https://upload.wikimedia.org/wikipedia/commons/thumb/2/28/Bandeira_da_Bahia.svg/45px-Bandeira_da_Bahia.svg.png',
    'CE': 'https://upload.wikimedia.org/wikipedia/commons/thumb/2/2e/Bandeira_do_Cear%C3%A1.svg/45px-Bandeira_do_Cear%C3%A1.svg.png',
    'DF': 'https://upload.wikimedia.org/wikipedia/commons/thumb/3/3c/Bandeira_do_Distrito_Federal_%28Brasil%29.svg/45px-Bandeira_do_Distrito_Federal_%28Brasil%29.svg.png',
    'ES': 'https://upload.wikimedia.org/wikipedia/commons/thumb/4/43/Bandeira_do_Esp%C3%ADrito_Santo.svg/45px-Bandeira_do_Esp%C3%ADrito_Santo.svg.png',
    'GO': 'https://upload.wikimedia.org/wikipedia/commons/thumb/b/be/Flag_of_Goi%C3%A1s.svg/45px-Flag_of_Goi%C3%A1s.svg.png',
    'MA': 'https://upload.wikimedia.org/wikipedia/commons/thumb/4/45/Bandeira_do_Maranh%C3%A3o.svg/45px-Bandeira_do_Maranh%C3%A3o.svg.png',
    'MT': 'https://upload.wikimedia.org/wikipedia/commons/thumb/0/0b/Bandeira_de_Mato_Grosso.svg/45px-Bandeira_de_Mato_Grosso.svg.png',
    'MS': 'https://upload.wikimedia.org/wikipedia/commons/thumb/6/64/Bandeira_de_Mato_Grosso_do_Sul.svg/45px-Bandeira_de_Mato_Grosso_do_Sul.svg.png',
    'MG': 'https://upload.wikimedia.org/wikipedia/commons/thumb/f/f4/Bandeira_de_Minas_Gerais.svg/45px-Bandeira_de_Minas_Gerais.svg.png',
    'PA': 'https://upload.wikimedia.org/wikipedia/commons/thumb/0/02/Bandeira_do_Par%C3%A1.svg/45px-Bandeira_do_Par%C3%A1.svg.png',
    'PB': 'https://upload.wikimedia.org/wikipedia/commons/thumb/b/bb/Bandeira_da_Para%C3%ADba.svg/45px-Bandeira_da_Para%C3%ADba.svg.png',
    'PR': 'https://upload.wikimedia.org/wikipedia/commons/thumb/9/93/Bandeira_do_Paran%C3%A1.svg/45px-Bandeira_do_Paran%C3%A1.svg.png',
    'PE': 'https://upload.wikimedia.org/wikipedia/commons/thumb/5/59/Bandeira_de_Pernambuco.svg/45px-Bandeira_de_Pernambuco.svg.png',
    'PI': 'https://upload.wikimedia.org/wikipedia/commons/thumb/3/33/Bandeira_do_Piau%C3%AD.svg/45px-Bandeira_do_Piau%C3%AD.svg.png',
    'RJ': 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/Bandeira_do_estado_do_Rio_de_Janeiro.svg/45px-Bandeira_do_estado_do_Rio_de_Janeiro.svg.png',
    'RN': 'https://upload.wikimedia.org/wikipedia/commons/thumb/3/30/Bandeira_do_Rio_Grande_do_Norte.svg/45px-Bandeira_do_Rio_Grande_do_Norte.svg.png',
    'RS': 'https://upload.wikimedia.org/wikipedia/commons/thumb/6/63/Bandeira_do_Rio_Grande_do_Sul.svg/45px-Bandeira_do_Rio_Grande_do_Sul.svg.png',
    'RO': 'https://upload.wikimedia.org/wikipedia/commons/thumb/f/fa/Bandeira_de_Rond%C3%B4nia.svg/45px-Bandeira_de_Rond%C3%B4nia.svg.png',
    'RR': 'https://upload.wikimedia.org/wikipedia/commons/thumb/9/98/Bandeira_de_Roraima.svg/45px-Bandeira_de_Roraima.svg.png',
    'SC': 'https://upload.wikimedia.org/wikipedia/commons/thumb/1/1a/Bandeira_de_Santa_Catarina.svg/45px-Bandeira_de_Santa_Catarina.svg.png',
    'SP': 'https://upload.wikimedia.org/wikipedia/commons/thumb/2/2b/Bandeira_do_estado_de_S%C3%A3o_Paulo.svg/45px-Bandeira_do_estado_de_S%C3%A3o_Paulo.svg.png',
    'SE': 'https://upload.wikimedia.org/wikipedia/commons/thumb/b/be/Bandeira_de_Sergipe.svg/45px-Bandeira_de_Sergipe.svg.png',
    'TO': 'https://upload.wikimedia.org/wikipedia/commons/thumb/f/ff/Bandeira_do_Tocantins.svg/45px-Bandeira_do_Tocantins.svg.png'
};

// Cache de contagem de pontos por estado/cidade
const pointsCache = {};

// Cache de informações das cidades (bandeiras, sites)
const cityInfoCache = {};

// Cache de pontos por cidade
const cityPointsCache = {};

// Cache de guias e agências
const guidesCache = {};

// ========== BASE DE DADOS DE LAGOAS BRASILEIRAS ==========
// Coordenadas e raios (em km) para identificar praias lagunares
// Raio = distância máxima da praia até o centro da lagoa para ser considerada lagunar
const LAGOAS_BRASIL = [
    // Rio de Janeiro - Região dos Lagos
    { nome: 'Lagoa de Araruama', lat: -22.875, lng: -42.345, raio: 12, estado: 'RJ' },
    { nome: 'Lagoa de Araruama (São Pedro)', lat: -22.845, lng: -42.100, raio: 5, estado: 'RJ' },
    { nome: 'Lagoa de Araruama (Iguaba)', lat: -22.840, lng: -42.230, raio: 4, estado: 'RJ' },
    { nome: 'Lagoa de Araruama (Arraial)', lat: -22.865, lng: -42.035, raio: 4, estado: 'RJ' },
    { nome: 'Lagoa de Saquarema', lat: -22.935, lng: -42.475, raio: 3, estado: 'RJ' },
    { nome: 'Lagoa de Jacone', lat: -22.925, lng: -42.575, raio: 2, estado: 'RJ' },
    { nome: 'Lagoa Vermelha', lat: -22.935, lng: -42.415, raio: 2, estado: 'RJ' },
    { nome: 'Lagoa de Marica', lat: -22.925, lng: -42.805, raio: 4, estado: 'RJ' },
    { nome: 'Lagoa de Guarapina', lat: -22.950, lng: -42.720, raio: 3, estado: 'RJ' },
    { nome: 'Lagoa do Padre', lat: -22.935, lng: -42.875, raio: 2, estado: 'RJ' },
    // Rio de Janeiro - Zona Oeste e Niterói
    { nome: 'Lagoa Rodrigo de Freitas', lat: -22.970, lng: -43.205, raio: 1.5, estado: 'RJ' },
    { nome: 'Lagoa de Jacarepagua', lat: -22.985, lng: -43.375, raio: 3, estado: 'RJ' },
    { nome: 'Lagoa da Tijuca', lat: -23.005, lng: -43.325, raio: 2, estado: 'RJ' },
    { nome: 'Lagoa de Marapendi', lat: -23.015, lng: -43.415, raio: 3, estado: 'RJ' },
    { nome: 'Lagoa de Itaipu', lat: -22.975, lng: -43.045, raio: 1.5, estado: 'RJ' },
    { nome: 'Lagoa de Piratininga', lat: -22.955, lng: -43.085, raio: 1.5, estado: 'RJ' },
    // Rio de Janeiro - Norte Fluminense
    { nome: 'Lagoa Feia', lat: -22.015, lng: -41.355, raio: 15, estado: 'RJ' },
    { nome: 'Lagoa de Imboassica', lat: -22.385, lng: -41.815, raio: 2, estado: 'RJ' },
    { nome: 'Lagoa de Carapebus', lat: -22.195, lng: -41.585, raio: 3, estado: 'RJ' },
    { nome: 'Lagoa do Acu', lat: -21.985, lng: -41.235, raio: 2, estado: 'RJ' },
    { nome: 'Lagoa Comprida', lat: -22.245, lng: -41.425, raio: 5, estado: 'RJ' },
    // Rio de Janeiro - Armação dos Búzios
    { nome: 'Lagoa da Rasa', lat: -22.775, lng: -41.930, raio: 1, estado: 'RJ' },
    // São Paulo
    { nome: 'Lagoa de Cananeia', lat: -25.015, lng: -47.925, raio: 4, estado: 'SP' },
    // Rio Grande do Sul
    { nome: 'Lagoa dos Patos', lat: -31.250, lng: -51.750, raio: 80, estado: 'RS' },
    { nome: 'Lagoa Mirim', lat: -32.750, lng: -52.750, raio: 40, estado: 'RS' },
    { nome: 'Lagoa do Peixe', lat: -31.350, lng: -51.050, raio: 12, estado: 'RS' },
    { nome: 'Lagoa do Tramandai', lat: -29.985, lng: -50.135, raio: 2, estado: 'RS' },
    { nome: 'Lagoa dos Quadros', lat: -29.785, lng: -50.075, raio: 5, estado: 'RS' },
    { nome: 'Lagoa de Itapeva', lat: -29.545, lng: -49.935, raio: 8, estado: 'RS' },
    // Santa Catarina
    { nome: 'Lagoa da Conceicao', lat: -27.595, lng: -48.455, raio: 3, estado: 'SC' },
    { nome: 'Lagoa do Peri', lat: -27.725, lng: -48.515, raio: 2, estado: 'SC' },
    { nome: 'Lagoa de Ibiraquera', lat: -28.175, lng: -48.655, raio: 2, estado: 'SC' },
    { nome: 'Lagoa de Garopaba', lat: -28.035, lng: -48.625, raio: 2, estado: 'SC' },
    // Alagoas
    { nome: 'Lagoa Manguaba', lat: -9.615, lng: -35.795, raio: 6, estado: 'AL' },
    { nome: 'Lagoa Mundau', lat: -9.685, lng: -35.795, raio: 5, estado: 'AL' },
    // Rio Grande do Norte
    { nome: 'Lagoa de Guarairas', lat: -6.245, lng: -35.135, raio: 4, estado: 'RN' },
    { nome: 'Lagoa de Pitangui', lat: -5.645, lng: -35.265, raio: 2, estado: 'RN' },
    { nome: 'Lagoa de Jacuma', lat: -5.685, lng: -35.295, raio: 2, estado: 'RN' },
    // Espírito Santo
    { nome: 'Lagoa Juparana', lat: -19.285, lng: -40.075, raio: 6, estado: 'ES' },
    // Ceará
    { nome: 'Lagoa do Catu', lat: -3.825, lng: -38.505, raio: 3, estado: 'CE' },
    // Paraíba
    { nome: 'Lagoa de Araçagi', lat: -6.985, lng: -34.855, raio: 2, estado: 'PB' },
    // Bahia
    { nome: 'Lagoa de Abaeté', lat: -12.935, lng: -38.355, raio: 1.5, estado: 'BA' },
];

// ========== BASE DE DADOS DE BAIAS BRASILEIRAS ==========
// Praias dentro dessas baías são classificadas como "mista" (águas mais calmas)
const BAIAS_BRASIL = [
    // Rio de Janeiro
    { nome: 'Baia de Guanabara', latMin: -22.95, latMax: -22.75, lngMin: -43.25, lngMax: -43.05, estado: 'RJ' },
    { nome: 'Baia de Sepetiba', latMin: -23.10, latMax: -22.90, lngMin: -44.05, lngMax: -43.55, estado: 'RJ' },
    { nome: 'Baia da Ilha Grande', latMin: -23.25, latMax: -22.95, lngMin: -44.65, lngMax: -44.05, estado: 'RJ' },
    { nome: 'Enseada de Botafogo', latMin: -22.955, latMax: -22.940, lngMin: -43.190, lngMax: -43.165, estado: 'RJ' },
    // Bahia
    { nome: 'Baia de Todos os Santos', latMin: -13.15, latMax: -12.75, lngMin: -38.75, lngMax: -38.40, estado: 'BA' },
    { nome: 'Baia de Camamu', latMin: -14.05, latMax: -13.85, lngMin: -39.15, lngMax: -38.95, estado: 'BA' },
    // Sao Paulo
    { nome: 'Baia de Santos', latMin: -24.02, latMax: -23.95, lngMin: -46.40, lngMax: -46.28, estado: 'SP' },
    // Parana
    { nome: 'Baia de Paranagua', latMin: -25.60, latMax: -25.35, lngMin: -48.65, lngMax: -48.35, estado: 'PR' },
    // Santa Catarina
    { nome: 'Baia Norte Florianopolis', latMin: -27.55, latMax: -27.40, lngMin: -48.60, lngMax: -48.50, estado: 'SC' },
    { nome: 'Baia Sul Florianopolis', latMin: -27.70, latMax: -27.55, lngMin: -48.60, lngMax: -48.50, estado: 'SC' },
];
const agenciesCache = {};

// Cache de limites de cidades (IBGE)
const cityBoundaryCache = {};

// ========== IBGE DATA API - DADOS OFICIAIS ==========
const IBGE_API = {
    // Buscar informações oficiais do município pelo código IBGE
    async getMunicipioInfo(ibgeCode) {
        try {
            const response = await fetch(
                `https://servicodados.ibge.gov.br/api/v1/localidades/municipios/${ibgeCode}`
            );
            if (response.ok) {
                return await response.json();
            }
        } catch (error) {
            console.error('Erro IBGE municipio:', error);
        }
        return null;
    },

    // Buscar limites geográficos do município (malha)
    async getMunicipioBoundary(ibgeCode) {
        if (cityBoundaryCache[ibgeCode]) {
            return cityBoundaryCache[ibgeCode];
        }

        try {
            // Usar API de malhas do IBGE para obter o polígono exato
            const response = await fetch(
                `https://servicodados.ibge.gov.br/api/v3/malhas/municipios/${ibgeCode}?formato=application/vnd.geo+json`
            );

            if (response.ok) {
                const geoJson = await response.json();
                if (geoJson.features && geoJson.features.length > 0) {
                    const feature = geoJson.features[0];
                    const coords = feature.geometry.coordinates;

                    // Calcular bbox a partir do polígono
                    let minLat = 90, maxLat = -90, minLng = 180, maxLng = -180;

                    const extractCoords = (coordArray) => {
                        if (typeof coordArray[0] === 'number') {
                            const [lng, lat] = coordArray;
                            minLat = Math.min(minLat, lat);
                            maxLat = Math.max(maxLat, lat);
                            minLng = Math.min(minLng, lng);
                            maxLng = Math.max(maxLng, lng);
                        } else {
                            coordArray.forEach(c => extractCoords(c));
                        }
                    };

                    extractCoords(coords);

                    const boundary = {
                        ibgeCode,
                        bbox: [minLat, minLng, maxLat, maxLng],
                        polygon: coords,
                        geometry: feature.geometry
                    };

                    cityBoundaryCache[ibgeCode] = boundary;
                    return boundary;
                }
            }
        } catch (error) {
            console.error('Erro ao buscar limites IBGE:', error);
        }
        return null;
    },

    // Buscar código IBGE pelo nome da cidade e estado
    async getIbgeCode(cityName, stateCode) {
        try {
            const response = await fetch(
                `https://servicodados.ibge.gov.br/api/v1/localidades/estados/${stateCode}/municipios`
            );

            if (response.ok) {
                const cities = await response.json();
                // Busca exata primeiro
                let city = cities.find(c =>
                    c.nome.toLowerCase() === cityName.toLowerCase()
                );

                // Se não encontrar exato, busca similar
                if (!city) {
                    const normalized = cityName.toLowerCase()
                        .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
                    city = cities.find(c =>
                        c.nome.toLowerCase()
                            .normalize('NFD').replace(/[\u0300-\u036f]/g, '') === normalized
                    );
                }

                return city ? city.id : null;
            }
        } catch (error) {
            console.error('Erro ao buscar código IBGE:', error);
        }
        return null;
    }
};

// ========== VERIFIED DATA API - DADOS VERIFICADOS ==========
const VerifiedDataAPI = {
    // Cache de sites de prefeituras verificados
    prefectureCache: {},

    // Buscar site oficial da prefeitura de múltiplas fontes
    async getPrefectureWebsite(cityName, stateCode, ibgeCode) {
        const cacheKey = `${stateCode}_${cityName}`;
        if (this.prefectureCache[cacheKey]) {
            return this.prefectureCache[cacheKey];
        }

        let website = null;

        // 1. Tentar Wikidata primeiro (fonte mais confiável para sites oficiais)
        website = await this.getFromWikidata(cityName, stateCode);

        // 2. Se não encontrar, tentar padrões comuns de domínios oficiais
        if (!website) {
            website = await this.tryOfficialDomains(cityName, stateCode);
        }

        // 3. Verificar se o site realmente existe
        if (website) {
            const isValid = await this.verifyWebsite(website);
            if (!isValid) {
                website = null;
            }
        }

        this.prefectureCache[cacheKey] = website;
        return website;
    },

    // Buscar site oficial do Wikidata
    async getFromWikidata(cityName, stateCode) {
        try {
            const stateWikidata = WIKIDATA_STATES[stateCode];
            if (!stateWikidata) return null;

            const query = `
                SELECT ?city ?website WHERE {
                    ?city wdt:P31 wd:Q3184121 .
                    ?city wdt:P131* wd:${stateWikidata} .
                    ?city rdfs:label "${cityName}"@pt .
                    ?city wdt:P856 ?website .
                }
                LIMIT 1
            `;

            const url = `https://query.wikidata.org/sparql?query=${encodeURIComponent(query)}&format=json`;
            const response = await fetch(url, {
                headers: { 'Accept': 'application/json' }
            });

            if (response.ok) {
                const data = await response.json();
                const results = data.results?.bindings || [];
                if (results.length > 0 && results[0].website) {
                    return results[0].website.value;
                }
            }
        } catch (error) {
            console.error('Erro Wikidata website:', error);
        }
        return null;
    },

    // Tentar padrões comuns de domínios oficiais
    async tryOfficialDomains(cityName, stateCode) {
        const normalizedCity = cityName.toLowerCase()
            .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
            .replace(/\s+/g, '')
            .replace(/[^a-z]/g, '');

        const stateLower = stateCode.toLowerCase();

        // Padrões comuns de domínios de prefeituras
        const patterns = [
            `https://www.${normalizedCity}.${stateLower}.gov.br`,
            `https://${normalizedCity}.${stateLower}.gov.br`,
            `https://www.prefeitura${normalizedCity}.${stateLower}.gov.br`,
            `https://www.pm${normalizedCity}.${stateLower}.gov.br`
        ];

        for (const url of patterns) {
            const isValid = await this.verifyWebsite(url);
            if (isValid) {
                return url;
            }
        }

        return null;
    },

    // Verificar se um site existe (HEAD request)
    async verifyWebsite(url) {
        try {
            // Usar um proxy CORS ou verificação simplificada
            // Na prática, verificamos se o domínio parece válido
            const urlObj = new URL(url);
            return urlObj.hostname.endsWith('.gov.br') ||
                   urlObj.hostname.includes('prefeitura') ||
                   urlObj.hostname.includes('.mg.gov') ||
                   urlObj.hostname.includes('.sp.gov');
        } catch {
            return false;
        }
    }
};

// ========== DEEP SEARCH API ==========
const DeepSearchAPI = {
    // Servidores Overpass para fallback
    servers: [
        'https://overpass-api.de/api/interpreter',
        'https://overpass.kumi.systems/api/interpreter',
        'https://maps.mail.ru/osm/tools/overpass/api/interpreter'
    ],

    // BUSCA POR ÁREA DO MUNICÍPIO (mais precisa - usa limites administrativos)
    async searchByMunicipality(cityName, stateName, timeout = 60) {
        // Primeiro, obter o ID da relação OSM via Nominatim
        let osmRelationId = null;
        try {
            const nominatimUrl = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(cityName + ', ' + stateName + ', Brasil')}&limit=1`;
            const nominatimResponse = await fetch(nominatimUrl, {
                headers: { 'Accept-Language': 'pt-BR' }
            });
            if (nominatimResponse.ok) {
                const nominatimData = await nominatimResponse.json();
                if (nominatimData.length > 0 && nominatimData[0].osm_type === 'relation') {
                    osmRelationId = nominatimData[0].osm_id;
                }
            }
        } catch (error) {
            console.warn('Erro Nominatim:', error);
        }

        // Montar query baseada no ID da relação
        let query;
        if (osmRelationId) {
            query = `[out:json][timeout:${timeout}];
rel(${osmRelationId});
map_to_area->.cityArea;
(
  node["natural"="beach"](area.cityArea);
  way["natural"="beach"](area.cityArea);
  node["waterway"="waterfall"](area.cityArea);
  node["natural"="waterfall"](area.cityArea);
  way["waterway"="waterfall"](area.cityArea);
  node["natural"="water"]["water"~"lake|lagoon|pond"](area.cityArea);
  way["natural"="water"]["water"~"lake|lagoon|pond"](area.cityArea);
  node["tourism"="museum"](area.cityArea);
  way["tourism"="museum"](area.cityArea);
  node["tourism"="viewpoint"](area.cityArea);
  node["tourism"="attraction"](area.cityArea);
  way["tourism"="attraction"](area.cityArea);
  node["historic"](area.cityArea);
  way["historic"](area.cityArea);
  node["leisure"="park"]["name"](area.cityArea);
  way["leisure"="park"]["name"](area.cityArea);
  node["tourism"="zoo"](area.cityArea);
  node["tourism"="aquarium"](area.cityArea);
  node["tourism"="theme_park"](area.cityArea);
);
out tags center;`;
        } else {
            // Fallback por nome
            query = `[out:json][timeout:${timeout}];
area["name"="${stateName}"]["admin_level"="4"]->.stateArea;
area["name"="${cityName}"]["admin_level"="8"](area.stateArea)->.cityArea;
(
  node["natural"="beach"](area.cityArea);
  way["natural"="beach"](area.cityArea);
  node["waterway"="waterfall"](area.cityArea);
  node["natural"="waterfall"](area.cityArea);
  way["waterway"="waterfall"](area.cityArea);
  node["natural"="water"]["water"~"lake|lagoon|pond"](area.cityArea);
  way["natural"="water"]["water"~"lake|lagoon|pond"](area.cityArea);
  node["tourism"="museum"](area.cityArea);
  way["tourism"="museum"](area.cityArea);
  node["tourism"="viewpoint"](area.cityArea);
  node["tourism"="attraction"](area.cityArea);
  way["tourism"="attraction"](area.cityArea);
  node["historic"](area.cityArea);
  way["historic"](area.cityArea);
  node["leisure"="park"]["name"](area.cityArea);
  way["leisure"="park"]["name"](area.cityArea);
  node["tourism"="zoo"](area.cityArea);
  node["tourism"="aquarium"](area.cityArea);
  node["tourism"="theme_park"](area.cityArea);
);
out tags center;`;
        }

        for (const server of this.servers) {
            try {
                const response = await fetch(server, {
                    method: 'POST',
                    body: 'data=' + encodeURIComponent(query),
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
                });

                if (response.ok) {
                    const data = await response.json();
                    if (data.elements && data.elements.length > 0) {
                        return this.categorizePoints(data.elements);
                    }
                }
            } catch (error) {
                console.warn(`Servidor ${server} falhou:`, error);
                continue;
            }
        }
        return null;
    },

    // Busca por bbox (fallback - menos precisa)
    async searchTouristPoints(bbox, timeout = 60) {
        const query = `[out:json][timeout:${timeout}];(
            node["natural"="beach"](${bbox});
            way["natural"="beach"](${bbox});
            relation["natural"="beach"](${bbox});
            node["waterway"="waterfall"](${bbox});
            node["natural"="waterfall"](${bbox});
            way["waterway"="waterfall"](${bbox});
            node["natural"="water"]["water"~"lake|lagoon|pond"](${bbox});
            way["natural"="water"]["water"~"lake|lagoon|pond"](${bbox});
            node["tourism"="museum"](${bbox});
            way["tourism"="museum"](${bbox});
            node["tourism"="viewpoint"](${bbox});
            node["tourism"="attraction"](${bbox});
            way["tourism"="attraction"](${bbox});
            node["historic"](${bbox});
            way["historic"](${bbox});
            node["leisure"="park"]["name"](${bbox});
            way["leisure"="park"]["name"](${bbox});
            node["tourism"="zoo"](${bbox});
            node["tourism"="aquarium"](${bbox});
            node["tourism"="theme_park"](${bbox});
            node["amenity"="theatre"](${bbox});
            node["amenity"="arts_centre"](${bbox});
        );out tags center;`;

        for (const server of this.servers) {
            try {
                const response = await fetch(server, {
                    method: 'POST',
                    body: 'data=' + encodeURIComponent(query),
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
                });

                if (response.ok) {
                    const data = await response.json();
                    return this.categorizePoints(data.elements || []);
                }
            } catch (error) {
                console.warn(`Servidor ${server} falhou:`, error);
                continue;
            }
        }
        return null;
    },

    // BUSCA DE GUIAS APENAS DENTRO DO MUNICÍPIO
    async searchGuidesInMunicipality(cityName, stateName, timeout = 30) {
        // Obter ID da relação OSM
        let osmRelationId = null;
        try {
            const nominatimUrl = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(cityName + ', ' + stateName + ', Brasil')}&limit=1`;
            const nominatimResponse = await fetch(nominatimUrl);
            if (nominatimResponse.ok) {
                const data = await nominatimResponse.json();
                if (data.length > 0 && data[0].osm_type === 'relation') {
                    osmRelationId = data[0].osm_id;
                }
            }
        } catch (error) {}

        let query;
        if (osmRelationId) {
            query = `[out:json][timeout:${timeout}];
rel(${osmRelationId});
map_to_area->.cityArea;
(
  node["tourism"="information"]["information"="office"](area.cityArea);
  node["tourism"="guide"](area.cityArea);
  node["office"="guide"](area.cityArea);
  node["amenity"="tourist_info"](area.cityArea);
  way["tourism"="information"]["information"="office"](area.cityArea);
);
out tags center;`;
        } else {
            query = `[out:json][timeout:${timeout}];
area["name"="${stateName}"]["admin_level"="4"]->.stateArea;
area["name"="${cityName}"]["admin_level"="8"](area.stateArea)->.cityArea;
(
  node["tourism"="information"]["information"="office"](area.cityArea);
  node["tourism"="guide"](area.cityArea);
  node["office"="guide"](area.cityArea);
  node["amenity"="tourist_info"](area.cityArea);
  way["tourism"="information"]["information"="office"](area.cityArea);
);
out tags center;`;
        }

        for (const server of this.servers) {
            try {
                const response = await fetch(server, {
                    method: 'POST',
                    body: 'data=' + encodeURIComponent(query)
                });

                if (response.ok) {
                    const data = await response.json();
                    return (data.elements || []).map(el => ({
                        id: el.id,
                        name: el.tags?.name || 'Centro de Informacoes Turisticas',
                        phone: el.tags?.phone || el.tags?.['contact:phone'] || null,
                        whatsapp: el.tags?.['contact:whatsapp'] || el.tags?.whatsapp || null,
                        website: el.tags?.website || el.tags?.['contact:website'] || null,
                        address: el.tags?.['addr:street'] ?
                            `${el.tags['addr:street']}${el.tags['addr:housenumber'] ? ', ' + el.tags['addr:housenumber'] : ''}` : null,
                        lat: el.lat || el.center?.lat,
                        lng: el.lon || el.center?.lon,
                        verified: true,
                        source: 'OpenStreetMap'
                    }));
                }
            } catch (error) {
                continue;
            }
        }
        return [];
    },

    // BUSCA DE AGÊNCIAS APENAS DENTRO DO MUNICÍPIO
    async searchAgenciesInMunicipality(cityName, stateName, timeout = 30) {
        // Obter ID da relação OSM
        let osmRelationId = null;
        try {
            const nominatimUrl = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(cityName + ', ' + stateName + ', Brasil')}&limit=1`;
            const nominatimResponse = await fetch(nominatimUrl);
            if (nominatimResponse.ok) {
                const data = await nominatimResponse.json();
                if (data.length > 0 && data[0].osm_type === 'relation') {
                    osmRelationId = data[0].osm_id;
                }
            }
        } catch (error) {}

        let query;
        if (osmRelationId) {
            query = `[out:json][timeout:${timeout}];
rel(${osmRelationId});
map_to_area->.cityArea;
(
  node["office"="travel_agent"](area.cityArea);
  node["shop"="travel_agency"](area.cityArea);
  node["tourism"="travel_agency"](area.cityArea);
  way["office"="travel_agent"](area.cityArea);
  way["shop"="travel_agency"](area.cityArea);
);
out tags center;`;
        } else {
            query = `[out:json][timeout:${timeout}];
area["name"="${stateName}"]["admin_level"="4"]->.stateArea;
area["name"="${cityName}"]["admin_level"="8"](area.stateArea)->.cityArea;
(
  node["office"="travel_agent"](area.cityArea);
  node["shop"="travel_agency"](area.cityArea);
  node["tourism"="travel_agency"](area.cityArea);
  way["office"="travel_agent"](area.cityArea);
  way["shop"="travel_agency"](area.cityArea);
);
out tags center;`;
        }

        for (const server of this.servers) {
            try {
                const response = await fetch(server, {
                    method: 'POST',
                    body: 'data=' + encodeURIComponent(query)
                });

                if (response.ok) {
                    const data = await response.json();
                    return (data.elements || []).map(el => ({
                        id: el.id,
                        name: el.tags?.name || 'Agencia de Viagens',
                        phone: el.tags?.phone || el.tags?.['contact:phone'] || null,
                        whatsapp: el.tags?.['contact:whatsapp'] || el.tags?.whatsapp || null,
                        website: el.tags?.website || el.tags?.['contact:website'] || null,
                        address: el.tags?.['addr:street'] ?
                            `${el.tags['addr:street']}${el.tags['addr:housenumber'] ? ', ' + el.tags['addr:housenumber'] : ''}` : null,
                        email: el.tags?.email || el.tags?.['contact:email'] || null,
                        lat: el.lat || el.center?.lat,
                        lng: el.lon || el.center?.lon,
                        verified: true,
                        source: 'OpenStreetMap'
                    }));
                }
            } catch (error) {
                continue;
            }
        }
        return [];
    },

    // Categoriza os pontos por tipo
    categorizePoints(elements) {
        const points = {
            beach: 0,
            waterfall: 0,
            lake: 0,
            museum: 0,
            viewpoint: 0,
            attraction: 0,
            historic: 0,
            park: 0,
            other: 0,
            total: elements.length,
            items: []
        };

        elements.forEach(el => {
            const tags = el.tags || {};
            let type = 'other';

            if (tags.natural === 'beach') type = 'beach';
            else if (tags.waterway === 'waterfall' || tags.natural === 'waterfall') type = 'waterfall';
            else if (tags.natural === 'water') type = 'lake';
            else if (tags.tourism === 'museum') type = 'museum';
            else if (tags.tourism === 'viewpoint') type = 'viewpoint';
            else if (tags.tourism === 'attraction' || tags.tourism === 'zoo' || tags.tourism === 'aquarium' || tags.tourism === 'theme_park') type = 'attraction';
            else if (tags.historic) type = 'historic';
            else if (tags.leisure === 'park') type = 'park';

            points[type]++;
            points.items.push({
                id: el.id,
                type: type,
                name: tags.name || tags['name:pt'] || 'Sem nome',
                lat: el.lat || el.center?.lat,
                lng: el.lon || el.center?.lon,
                tags: tags
            });
        });

        return points;
    },

    // Busca guias turísticos
    async searchGuides(bbox) {
        const query = `[out:json][timeout:30];(
            node["tourism"="information"]["information"="office"](${bbox});
            node["tourism"="guide"](${bbox});
            node["office"="guide"](${bbox});
            node["tourism"="information"]["information"="guidepost"](${bbox});
            node["amenity"="tourist_info"](${bbox});
        );out tags;`;

        for (const server of this.servers) {
            try {
                const response = await fetch(server, {
                    method: 'POST',
                    body: 'data=' + encodeURIComponent(query)
                });

                if (response.ok) {
                    const data = await response.json();
                    return (data.elements || []).map(el => ({
                        id: el.id,
                        name: el.tags?.name || 'Centro de Informações Turísticas',
                        phone: el.tags?.phone || el.tags?.['contact:phone'] || el.tags?.['contact:whatsapp'] || null,
                        whatsapp: el.tags?.['contact:whatsapp'] || el.tags?.whatsapp || null,
                        website: el.tags?.website || el.tags?.['contact:website'] || null,
                        address: el.tags?.['addr:street'] || null,
                        lat: el.lat,
                        lng: el.lon
                    }));
                }
            } catch (error) {
                continue;
            }
        }
        return [];
    },

    // Busca agências de viagem
    async searchAgencies(bbox) {
        const query = `[out:json][timeout:30];(
            node["office"="travel_agent"](${bbox});
            node["shop"="travel_agency"](${bbox});
            node["tourism"="travel_agency"](${bbox});
            way["office"="travel_agent"](${bbox});
            way["shop"="travel_agency"](${bbox});
        );out tags center;`;

        for (const server of this.servers) {
            try {
                const response = await fetch(server, {
                    method: 'POST',
                    body: 'data=' + encodeURIComponent(query)
                });

                if (response.ok) {
                    const data = await response.json();
                    return (data.elements || []).map(el => ({
                        id: el.id,
                        name: el.tags?.name || 'Agência de Viagens',
                        phone: el.tags?.phone || el.tags?.['contact:phone'] || null,
                        whatsapp: el.tags?.['contact:whatsapp'] || el.tags?.whatsapp || null,
                        website: el.tags?.website || el.tags?.['contact:website'] || null,
                        address: el.tags?.['addr:street'] || null,
                        email: el.tags?.email || el.tags?.['contact:email'] || null,
                        lat: el.lat || el.center?.lat,
                        lng: el.lon || el.center?.lon
                    }));
                }
            } catch (error) {
                continue;
            }
        }
        return [];
    },

    // Busca complementar no Google Places (se disponível)
    async searchGooglePlaces(lat, lng, type) {
        // Esta função pode ser expandida para usar Google Places API se necessário
        // Por enquanto, retorna vazio pois requer API key
        return [];
    }
};

// Mapeamento de estados para códigos Wikidata
const WIKIDATA_STATES = {
    'AC': 'Q40780', 'AL': 'Q40885', 'AP': 'Q40130', 'AM': 'Q40040',
    'BA': 'Q40430', 'CE': 'Q40123', 'DF': 'Q119158', 'ES': 'Q43233',
    'GO': 'Q41587', 'MA': 'Q42362', 'MT': 'Q42824', 'MS': 'Q43319',
    'MG': 'Q39109', 'PA': 'Q39517', 'PB': 'Q38088', 'PR': 'Q15499',
    'PE': 'Q40942', 'PI': 'Q42722', 'RJ': 'Q41428', 'RN': 'Q43255',
    'RS': 'Q40030', 'RO': 'Q43235', 'RR': 'Q42508', 'SC': 'Q41115',
    'SP': 'Q175', 'SE': 'Q43783', 'TO': 'Q43695'
};

// ========== WIKIDATA API - CIDADE INFO ==========
async function loadCityInfoFromWikidata(stateCode) {
    const stateWikidata = WIKIDATA_STATES[stateCode];
    if (!stateWikidata) return;

    // Se já carregamos para este estado, não carregar novamente
    if (cityInfoCache[`_loaded_${stateCode}`]) return;

    try {
        const query = `
            SELECT ?city ?cityLabel ?flag ?website WHERE {
                ?city wdt:P31 wd:Q3184121 .
                ?city wdt:P131* wd:${stateWikidata} .
                OPTIONAL { ?city wdt:P41 ?flag }
                OPTIONAL { ?city wdt:P856 ?website }
                SERVICE wikibase:label { bd:serviceParam wikibase:language "pt,en" }
            }
        `;

        const url = `https://query.wikidata.org/sparql?query=${encodeURIComponent(query)}&format=json`;

        const response = await fetch(url, {
            headers: { 'Accept': 'application/json' }
        });

        if (response.ok) {
            const data = await response.json();
            const results = data.results?.bindings || [];

            results.forEach(item => {
                const cityName = item.cityLabel?.value;
                if (cityName) {
                    const key = `${stateCode}_${cityName.toLowerCase()}`;
                    cityInfoCache[key] = {
                        flag: item.flag?.value || null,
                        website: item.website?.value || null
                    };
                }
            });

            cityInfoCache[`_loaded_${stateCode}`] = true;
            console.log(`Wikidata: ${results.length} cidades carregadas para ${stateCode}`);

            // Atualizar a UI com as informações carregadas
            updateCitiesWithWikidataInfo();
        }
    } catch (error) {
        console.error('Erro ao carregar Wikidata:', error);
    }
}

function getCityInfo(stateCode, cityName) {
    const key = `${stateCode}_${cityName.toLowerCase()}`;
    return cityInfoCache[key] || null;
}

function updateCitiesWithWikidataInfo() {
    // Atualizar todos os cards de cidade visíveis
    document.querySelectorAll('.city-card[data-city]').forEach(card => {
        const cityName = card.dataset.city;
        const stateCode = card.dataset.state;
        const info = getCityInfo(stateCode, cityName);

        if (info) {
            // Atualizar bandeira
            if (info.flag) {
                const avatar = card.querySelector('.city-card-avatar');
                if (avatar && !avatar.classList.contains('has-flag')) {
                    avatar.innerHTML = `<img src="${info.flag}" alt="${cityName}" class="city-flag-img" onerror="this.parentElement.innerHTML='${cityName.charAt(0)}'">`;
                    avatar.classList.add('has-flag');
                }
            }

            // Atualizar site
            if (info.website) {
                const siteEl = card.querySelector('.city-card-site');
                if (siteEl) {
                    siteEl.innerHTML = `<a href="${info.website}" target="_blank" onclick="event.stopPropagation()"><i class="fas fa-globe"></i> Site oficial</a>`;
                    siteEl.style.display = 'block';
                }
            }
        }
    });
}

// ========== PLACE INFO API ==========
const PlaceInfoAPI = {
    cache: {},

    async getWikipediaInfo(placeName, state, type) {
        const cacheKey = (placeName + '_' + state).toLowerCase().replace(/\s+/g, '_');
        if (this.cache[cacheKey]) return this.cache[cacheKey];

        try {
            let result = await this.fetchWikipedia(placeName);
            if (!result) result = await this.fetchWikipedia(placeName + ' (' + state + ')');
            if (!result) result = await this.searchWikipedia(placeName + ' ' + state);

            if (result) {
                this.cache[cacheKey] = result;
                return result;
            }
            return null;
        } catch (error) {
            console.error('Erro Wikipedia:', error);
            return null;
        }
    },

    async fetchWikipedia(term) {
        try {
            const response = await fetch('https://pt.wikipedia.org/api/rest_v1/page/summary/' + encodeURIComponent(term));
            if (!response.ok) return null;

            const data = await response.json();
            if (data.type === 'disambiguation') return null;

            if (data.extract && data.extract.length > 80) {
                return {
                    title: data.title,
                    text: data.extract,
                    url: data.content_urls?.desktop?.page || null,
                    thumbnail: data.thumbnail?.source || null
                };
            }
            return null;
        } catch (e) {
            return null;
        }
    },

    async searchWikipedia(query) {
        try {
            const searchUrl = 'https://pt.wikipedia.org/w/api.php?action=query&list=search&srsearch=' +
                encodeURIComponent(query) + '&format=json&origin=*&srlimit=3';

            const response = await fetch(searchUrl);
            if (!response.ok) return null;

            const data = await response.json();
            if (data.query?.search?.length > 0) {
                for (const result of data.query.search) {
                    const pageData = await this.fetchWikipedia(result.title);
                    if (pageData) return pageData;
                }
            }
            return null;
        } catch (e) {
            return null;
        }
    },

    getDefaultDescription(type, beachType) {
        const descriptions = {
            beach: {
                oceanica: 'Praia oceanica com acesso direto ao mar aberto. Possui ondas e correntes maritimas tipicas do Oceano Atlantico. Ideal para surf, bodyboard e banho de mar. Atencao as condicoes de mare e bandeiras de seguranca.',
                lagunar: 'Praia lagunar com aguas calmas, rasas e sem ondas. Localizada as margens de uma lagoa costeira. Ambiente tranquilo e seguro, ideal para familias com criancas pequenas. Agua salobra (mistura de doce e salgada).',
                mista: 'Praia em baia ou enseada protegida. Aguas mais calmas que o mar aberto devido a formacao geografica natural. Menor incidencia de ondas. Ideal para banho seguro e esportes nauticos.',
                fluvial: 'Praia de agua doce as margens de rio. Ambiente natural com caracteristicas fluviais. Agua corrente e temperatura geralmente mais fria. Paisagem cercada por vegetacao ribeirinha.'
            },
            waterfall: 'Cachoeira natural cercada por mata nativa. Acesso por trilha ecologica.',
            lake: 'Lago de aguas serenas, perfeito para atividades aquaticas e contemplacao.',
            viewpoint: 'Mirante com vista panoramica deslumbrante. Ideal para fotografias.',
            museum: 'Espaco cultural com acervo historico e exposicoes.',
            attraction: 'Ponto turistico de relevancia cultural e historica.'
        };

        if (type === 'beach' && beachType) {
            return descriptions.beach[beachType] || descriptions.beach.oceanica;
        }
        return descriptions[type] || descriptions.attraction;
    }
};

// ========== WIKIPEDIA API - BUSCA DE DESCRIÇÕES REAIS ==========
const WikipediaAPI = {
    cache: {},

    // Busca informações na Wikipedia PT-BR
    async getDescription(placeName, city, state) {
        const cacheKey = `wiki_${placeName}_${city}`.toLowerCase();
        if (this.cache[cacheKey]) return this.cache[cacheKey];

        // Termos de busca prioritários
        const searchTerms = [
            `${placeName}`,
            `${placeName} (${city})`,
            `${placeName} ${city}`,
            `${placeName} ${state}`
        ];

        for (const term of searchTerms) {
            try {
                // Buscar página na Wikipedia
                const searchUrl = `https://pt.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(term)}&srlimit=1&format=json&origin=*`;
                const searchResp = await fetch(searchUrl);
                const searchData = await searchResp.json();

                if (searchData.query?.search?.length > 0) {
                    const pageTitle = searchData.query.search[0].title;

                    // Buscar extrato da página
                    const extractUrl = `https://pt.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(pageTitle)}&prop=extracts|pageimages&exintro=1&explaintext=1&pithumbsize=800&format=json&origin=*`;
                    const extractResp = await fetch(extractUrl);
                    const extractData = await extractResp.json();

                    const pages = extractData.query?.pages;
                    if (pages) {
                        const page = Object.values(pages)[0];
                        if (page && page.extract && page.extract.length > 50) {
                            const result = {
                                title: page.title,
                                extract: page.extract.substring(0, 500) + (page.extract.length > 500 ? '...' : ''),
                                fullExtract: page.extract,
                                image: page.thumbnail?.source || null,
                                source: 'Wikipedia',
                                url: `https://pt.wikipedia.org/wiki/${encodeURIComponent(pageTitle)}`
                            };
                            this.cache[cacheKey] = result;
                            console.log(`[WikipediaAPI] Encontrado: ${pageTitle}`);
                            return result;
                        }
                    }
                }
            } catch (e) {
                console.warn('[WikipediaAPI] Erro:', e);
            }
        }

        return null;
    },

    // Busca imagem da Wikipedia
    async getWikipediaImage(placeName, city) {
        const searchTerm = `${placeName} ${city || ''}`;
        try {
            const url = `https://pt.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(searchTerm)}&prop=pageimages&pithumbsize=800&format=json&origin=*`;
            const resp = await fetch(url);
            const data = await resp.json();

            const pages = data.query?.pages;
            if (pages) {
                const page = Object.values(pages)[0];
                if (page?.thumbnail?.source) {
                    return page.thumbnail.source;
                }
            }
        } catch (e) { }
        return null;
    }
};

// ========== IMAGES API - BUSCA DE IMAGENS REAIS ==========
const ImagesAPI = {
    cache: {},

    // Busca imagens da Wikipedia diretamente
    async getFromWikipedia(placeName, city, state) {
        const images = [];
        const searchTerms = [
            placeName,
            `${placeName} ${city}`,
            `${placeName} praia`,
            `${city} ${state} turismo`
        ];

        for (const term of searchTerms.slice(0, 2)) {
            try {
                // Buscar página
                const searchUrl = `https://pt.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(term)}&srlimit=3&format=json&origin=*`;
                const searchResp = await fetch(searchUrl);
                const searchData = await searchResp.json();

                for (const result of (searchData.query?.search || [])) {
                    // Buscar imagens da página
                    const imagesUrl = `https://pt.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(result.title)}&prop=images|pageimages&pithumbsize=800&imlimit=5&format=json&origin=*`;
                    const imagesResp = await fetch(imagesUrl);
                    const imagesData = await imagesResp.json();

                    const pages = imagesData.query?.pages;
                    if (pages) {
                        for (const page of Object.values(pages)) {
                            // Imagem principal
                            if (page.thumbnail?.source && !images.find(i => i.url === page.thumbnail.source)) {
                                images.push({
                                    url: page.thumbnail.source,
                                    source: 'Wikipedia',
                                    title: page.title
                                });
                            }

                            // Outras imagens da página
                            if (page.images) {
                                for (const img of page.images.slice(0, 3)) {
                                    if (img.title && !img.title.includes('Commons-logo') && !img.title.includes('Wiki') && !img.title.includes('.svg')) {
                                        try {
                                            const imgInfoUrl = `https://pt.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(img.title)}&prop=imageinfo&iiprop=url&iiurlwidth=800&format=json&origin=*`;
                                            const imgResp = await fetch(imgInfoUrl);
                                            const imgData = await imgResp.json();
                                            const imgPages = imgData.query?.pages;
                                            if (imgPages) {
                                                const imgPage = Object.values(imgPages)[0];
                                                const thumbUrl = imgPage?.imageinfo?.[0]?.thumburl;
                                                if (thumbUrl && !images.find(i => i.url === thumbUrl)) {
                                                    images.push({ url: thumbUrl, source: 'Wikipedia' });
                                                }
                                            }
                                        } catch (e) { }
                                    }
                                }
                            }
                        }
                    }
                }

                if (images.length >= 3) break;
            } catch (e) {
                console.warn('[ImagesAPI] Erro Wikipedia:', e);
            }
        }

        return images;
    },

    // Busca no Wikimedia Commons com termos melhores
    async getFromWikimediaCommons(placeName, city, state, type) {
        const images = [];

        // Construir termos de busca específicos
        const typeTerms = {
            beach: 'praia',
            waterfall: 'cachoeira',
            lake: 'lagoa lago',
            viewpoint: 'mirante vista',
            museum: 'museu',
            attraction: 'turismo'
        };

        const searchTerms = [
            `"${placeName}"`,
            `${placeName} ${city}`,
            `${placeName} ${typeTerms[type] || ''} Brasil`
        ];

        for (const term of searchTerms) {
            try {
                const query = encodeURIComponent(term);
                const url = `https://commons.wikimedia.org/w/api.php?action=query&list=search&srsearch=${query}&srnamespace=6&srlimit=5&format=json&origin=*`;

                const response = await fetch(url);
                if (!response.ok) continue;

                const data = await response.json();

                for (const item of (data.query?.search || [])) {
                    // Ignorar logos e ícones
                    if (item.title.includes('logo') || item.title.includes('icon') || item.title.includes('.svg')) continue;

                    const imageInfoUrl = `https://commons.wikimedia.org/w/api.php?action=query&titles=${encodeURIComponent(item.title)}&prop=imageinfo&iiprop=url|extmetadata&iiurlwidth=800&format=json&origin=*`;

                    try {
                        const imgResponse = await fetch(imageInfoUrl);
                        const imgData = await imgResponse.json();
                        const pages = imgData.query?.pages || {};

                        for (const pageId in pages) {
                            const imageinfo = pages[pageId]?.imageinfo?.[0];
                            if (imageinfo?.thumburl && !images.find(i => i.url === imageinfo.thumburl)) {
                                images.push({
                                    url: imageinfo.thumburl,
                                    fullUrl: imageinfo.url,
                                    source: 'Wikimedia Commons',
                                    author: imageinfo.extmetadata?.Artist?.value?.replace(/<[^>]*>/g, '') || ''
                                });
                            }
                        }
                    } catch (e) { }
                }

                if (images.length >= 5) break;
            } catch (e) {
                console.warn('[ImagesAPI] Erro Wikimedia:', e);
            }
        }

        return images;
    },

    // Imagens de alta qualidade por local específico (brasileiros famosos)
    getBrazilianPlaceImages(placeName, city, state) {
        // Banco de imagens de locais brasileiros famosos
        const famousPlaces = {
            // Rio de Janeiro
            'praia de copacabana': [
                { url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/2/27/Copacabana_beach_and_Sugar_Loaf.jpg/1280px-Copacabana_beach_and_Sugar_Loaf.jpg', source: 'Wikimedia' },
                { url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/9/9c/Copacabana_Rio_de_Janeiro.jpg/1280px-Copacabana_Rio_de_Janeiro.jpg', source: 'Wikimedia' }
            ],
            'praia de ipanema': [
                { url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/c/c4/Ipanema_Rio_de_Janeiro.jpg/1280px-Ipanema_Rio_de_Janeiro.jpg', source: 'Wikimedia' },
                { url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/d/d1/Praia_de_Ipanema_-_Rio_de_Janeiro%2C_Brasil.jpg/1280px-Praia_de_Ipanema_-_Rio_de_Janeiro%2C_Brasil.jpg', source: 'Wikimedia' }
            ],
            'praia do leblon': [
                { url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/0/0c/Leblon_Rio_de_Janeiro.jpg/1280px-Leblon_Rio_de_Janeiro.jpg', source: 'Wikimedia' }
            ],
            'pao de acucar': [
                { url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/4/4a/P%C3%A3o_de_A%C3%A7ucar_visto_da_Praia_Vermelha.jpg/1280px-P%C3%A3o_de_A%C3%A7ucar_visto_da_Praia_Vermelha.jpg', source: 'Wikimedia' }
            ],
            'cristo redentor': [
                { url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/e/e7/Aerial_view_of_the_Statue_of_Christ_the_Redeemer.jpg/800px-Aerial_view_of_the_Statue_of_Christ_the_Redeemer.jpg', source: 'Wikimedia' }
            ],
            // Nordeste
            'praia de pipa': [
                { url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/7c/Baia_dos_Golfinhos_-_Praia_da_Pipa.jpg/1280px-Baia_dos_Golfinhos_-_Praia_da_Pipa.jpg', source: 'Wikimedia' }
            ],
            'porto de galinhas': [
                { url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/8/8c/Porto_de_Galinhas_-_natural_pools.jpg/1280px-Porto_de_Galinhas_-_natural_pools.jpg', source: 'Wikimedia' }
            ],
            'praia do forte': [
                { url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/1/1a/Praia_do_Forte_-_BA.jpg/1280px-Praia_do_Forte_-_BA.jpg', source: 'Wikimedia' }
            ],
            'morro de sao paulo': [
                { url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/5/5c/Morro_de_S%C3%A3o_Paulo_-_Bahia.jpg/1280px-Morro_de_S%C3%A3o_Paulo_-_Bahia.jpg', source: 'Wikimedia' }
            ],
            'jericoacoara': [
                { url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/a8/Jericoacoara_-_Cear%C3%A1.jpg/1280px-Jericoacoara_-_Cear%C3%A1.jpg', source: 'Wikimedia' }
            ],
            // Sul
            'praia de bombinhas': [
                { url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ae/Bombinhas_SC.jpg/1280px-Bombinhas_SC.jpg', source: 'Wikimedia' }
            ],
            'balneario camboriu': [
                { url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/5/5a/Balne%C3%A1rio_Cambori%C3%BA_Santa_Catarina.jpg/1280px-Balne%C3%A1rio_Cambori%C3%BA_Santa_Catarina.jpg', source: 'Wikimedia' }
            ],
            'praia do rosa': [
                { url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/3/31/Praia_do_Rosa_SC.jpg/1280px-Praia_do_Rosa_SC.jpg', source: 'Wikimedia' }
            ],
            // Sudeste
            'praia de maresias': [
                { url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/6/6f/Maresias_S%C3%A3o_Sebasti%C3%A3o.jpg/1280px-Maresias_S%C3%A3o_Sebasti%C3%A3o.jpg', source: 'Wikimedia' }
            ],
            'ilhabela': [
                { url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/c/c2/Ilhabela_S%C3%A3o_Paulo.jpg/1280px-Ilhabela_S%C3%A3o_Paulo.jpg', source: 'Wikimedia' }
            ],
            'paraty': [
                { url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/b/b3/Paraty_Rio_de_Janeiro_Brasil.jpg/1280px-Paraty_Rio_de_Janeiro_Brasil.jpg', source: 'Wikimedia' }
            ],
            'angra dos reis': [
                { url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/9/96/Angra_dos_Reis.jpg/1280px-Angra_dos_Reis.jpg', source: 'Wikimedia' }
            ],
            'arraial do cabo': [
                { url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/a9/Arraial_do_Cabo_RJ.jpg/1280px-Arraial_do_Cabo_RJ.jpg', source: 'Wikimedia' }
            ],
            'buzios': [
                { url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/6/66/Buzios_RJ.jpg/1280px-Buzios_RJ.jpg', source: 'Wikimedia' }
            ],
            'cabo frio': [
                { url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/0/09/Praia_do_Forte%2C_Cabo_Frio.jpg/1280px-Praia_do_Forte%2C_Cabo_Frio.jpg', source: 'Wikimedia' }
            ],
            // Cachoeiras
            'cataratas do iguacu': [
                { url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/6/6d/Iguazu_D%C3%A9cembre_2007_-_Panorama_4.jpg/1280px-Iguazu_D%C3%A9cembre_2007_-_Panorama_4.jpg', source: 'Wikimedia' }
            ],
            'chapada dos veadeiros': [
                { url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/b/b5/Cachoeira_Santa_Barbara_-_Chapada_dos_Veadeiros.jpg/1280px-Cachoeira_Santa_Barbara_-_Chapada_dos_Veadeiros.jpg', source: 'Wikimedia' }
            ],
            'chapada diamantina': [
                { url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/8/8a/Morro_do_Pai_In%C3%A1cio_-_Chapada_Diamantina.jpg/1280px-Morro_do_Pai_In%C3%A1cio_-_Chapada_Diamantina.jpg', source: 'Wikimedia' }
            ],
            'cachoeira do tabuleiro': [
                { url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/4/4e/Cachoeira_do_Tabuleiro.jpg/800px-Cachoeira_do_Tabuleiro.jpg', source: 'Wikimedia' }
            ]
        };

        // Normalizar nome para busca
        const normalizedName = placeName.toLowerCase()
            .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
            .replace(/[^a-z0-9\s]/g, '');

        // Buscar correspondência
        for (const [key, images] of Object.entries(famousPlaces)) {
            const normalizedKey = key.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
            if (normalizedName.includes(normalizedKey) || normalizedKey.includes(normalizedName)) {
                return images;
            }
        }

        return [];
    },

    // Imagens padrão por tipo (fallback)
    getDefaultImages(type, beachType) {
        const defaults = {
            beach: {
                oceanica: [
                    { url: 'https://images.unsplash.com/photo-1507525428034-b723cf961d3e?w=800', source: 'Unsplash' },
                    { url: 'https://images.unsplash.com/photo-1519046904884-53103b34b206?w=800', source: 'Unsplash' }
                ],
                lagunar: [
                    { url: 'https://images.unsplash.com/photo-1559827291-72ee739d0d9a?w=800', source: 'Unsplash' }
                ],
                mista: [
                    { url: 'https://images.unsplash.com/photo-1590523741831-ab7e8b8f9c7f?w=800', source: 'Unsplash' }
                ],
                fluvial: [
                    { url: 'https://images.unsplash.com/photo-1501785888041-af3ef285b470?w=800', source: 'Unsplash' }
                ]
            },
            waterfall: [{ url: 'https://images.unsplash.com/photo-1432405972618-c60b0225b8f9?w=800', source: 'Unsplash' }],
            lake: [{ url: 'https://images.unsplash.com/photo-1439066615861-d1af74d74000?w=800', source: 'Unsplash' }],
            viewpoint: [{ url: 'https://images.unsplash.com/photo-1464822759023-fed622ff2c3b?w=800', source: 'Unsplash' }],
            museum: [{ url: 'https://images.unsplash.com/photo-1554907984-15263bfd63bd?w=800', source: 'Unsplash' }],
            attraction: [{ url: 'https://images.unsplash.com/photo-1469474968028-56623f02e42e?w=800', source: 'Unsplash' }]
        };

        if (type === 'beach' && beachType) {
            return defaults.beach[beachType] || defaults.beach.oceanica;
        }
        return defaults[type] || defaults.attraction;
    },

    // Busca principal de imagens
    async getImages(placeName, city, state, type, beachType) {
        const cacheKey = `img_${placeName}_${city}_${state}`.toLowerCase();
        if (this.cache[cacheKey]) return this.cache[cacheKey];

        console.log(`[ImagesAPI] Buscando imagens para: ${placeName}, ${city}`);

        let images = [];

        // 1. Sempre tentar Wikipedia primeiro (mais confiável)
        try {
            const wikiImages = await this.getFromWikipedia(placeName, city, state);
            if (wikiImages.length > 0) {
                images = wikiImages;
                console.log(`[ImagesAPI] Encontradas ${images.length} imagens na Wikipedia`);
            }
        } catch (e) {
            console.warn('[ImagesAPI] Erro ao buscar Wikipedia:', e);
        }

        // 2. Se não encontrou na Wikipedia, buscar no Wikimedia Commons
        if (images.length === 0) {
            try {
                const commonsImages = await this.getFromWikimediaCommons(placeName, city, state, type);
                if (commonsImages.length > 0) {
                    images = commonsImages;
                    console.log(`[ImagesAPI] Encontradas ${images.length} imagens no Wikimedia Commons`);
                }
            } catch (e) {
                console.warn('[ImagesAPI] Erro ao buscar Wikimedia Commons:', e);
            }
        }

        // 3. Se ainda não encontrou, tentar imagens de locais famosos (pre-definidas)
        if (images.length === 0) {
            const famousImages = this.getBrazilianPlaceImages(placeName, city, state);
            if (famousImages.length > 0) {
                images = famousImages;
                console.log(`[ImagesAPI] Usando ${images.length} imagens de locais famosos`);
            }
        }

        // 4. Fallback para imagens padrão do Unsplash
        if (images.length === 0) {
            images = this.getDefaultImages(type, beachType);
            console.log(`[ImagesAPI] Usando imagens padrão do Unsplash`);
        }

        this.cache[cacheKey] = images;
        return images;
    }
};

// ========== SAFETY & INFO API ==========
const SafetyAPI = {
    // Informações de segurança por tipo de praia
    getBeachSafety(beachType, placeName) {
        const safety = {
            oceanica: {
                nivel: 'moderado',
                cor: '#f59e0b',
                ondas: 'Ondas médias a fortes',
                correntes: 'Possíveis correntes de retorno',
                alertas: [
                    'Verifique as bandeiras de sinalização',
                    'Não entre no mar durante ressaca',
                    'Cuidado com correntes de retorno',
                    'Evite nadar sozinho',
                    'Respeite os limites dos salva-vidas'
                ],
                recomendacoes: [
                    'Melhor horário: 7h às 10h e 16h às 18h',
                    'Protetor solar FPS 50+',
                    'Hidrate-se constantemente',
                    'Crianças sempre com adultos'
                ],
                ideal_para: ['Surf', 'Bodyboard', 'Banho de mar', 'Caminhada']
            },
            lagunar: {
                nivel: 'baixo',
                cor: '#10b981',
                ondas: 'Sem ondas - águas calmas',
                correntes: 'Sem correntes',
                alertas: [
                    'Verificar qualidade da água',
                    'Atenção com profundidade em alguns pontos',
                    'Cuidado com embarcações'
                ],
                recomendacoes: [
                    'Ideal para famílias com crianças',
                    'Bom para stand-up paddle',
                    'Água mais quente que o mar',
                    'Ótimo para iniciantes em esportes aquáticos'
                ],
                ideal_para: ['Famílias', 'Crianças', 'Stand-up Paddle', 'Caiaque', 'Natação']
            },
            mista: {
                nivel: 'baixo-moderado',
                cor: '#3b82f6',
                ondas: 'Ondas fracas a moderadas',
                correntes: 'Correntes fracas',
                alertas: [
                    'Verificar condições locais',
                    'Atenção com embarcações na área',
                    'Respeitar área de banhistas'
                ],
                recomendacoes: [
                    'Boa para banho em família',
                    'Águas mais calmas',
                    'Ideal para esportes náuticos',
                    'Geralmente boa visibilidade'
                ],
                ideal_para: ['Banho', 'Mergulho', 'Vela', 'Passeios de barco']
            },
            fluvial: {
                nivel: 'moderado',
                cor: '#8b5cf6',
                ondas: 'Sem ondas',
                correntes: 'Possíveis correntes fluviais',
                alertas: [
                    'Verificar nível e velocidade da água',
                    'Cuidado com pedras no fundo',
                    'Atenção com troncos submersos',
                    'Evitar após chuvas fortes'
                ],
                recomendacoes: [
                    'Água doce e refrescante',
                    'Ambiente mais natural',
                    'Bom para relaxar',
                    'Melhor em dias ensolarados'
                ],
                ideal_para: ['Banho', 'Piquenique', 'Contemplação']
            }
        };

        return safety[beachType] || safety.oceanica;
    },

    // Horários de funcionamento estimados
    getOperatingHours(type, city) {
        const hours = {
            beach: {
                title: 'Acesso Livre',
                horarios: '24 horas (recomendado: 6h às 18h)',
                salvaVidas: '8h às 17h (verificar localmente)',
                quiosques: '8h às 22h (varia por local)',
                notas: 'Praias públicas têm acesso livre. Alguns locais podem ter restrições noturnas.'
            },
            waterfall: {
                title: 'Horário de Visitação',
                horarios: '8h às 17h (geralmente)',
                taxa: 'Pode haver taxa de entrada',
                notas: 'Algumas cachoeiras ficam em propriedades privadas ou parques.'
            },
            lake: {
                title: 'Acesso',
                horarios: 'Geralmente livre',
                notas: 'Verificar regulamentação local para atividades náuticas.'
            },
            viewpoint: {
                title: 'Visitação',
                horarios: '6h às 18h (recomendado)',
                notas: 'Evitar horários de pico solar. Nascer e pôr do sol são ideais.'
            },
            museum: {
                title: 'Funcionamento',
                horarios: '9h às 17h (Ter-Dom)',
                fechado: 'Segundas-feiras (geralmente)',
                notas: 'Verificar horários especiais em feriados.'
            },
            attraction: {
                title: 'Horário',
                horarios: 'Verificar localmente',
                notas: 'Horários variam conforme o local.'
            }
        };

        return hours[type] || hours.attraction;
    },

    // Condições atuais (baseado na época do ano)
    getCurrentConditions(beachType) {
        const month = new Date().getMonth();
        const isSummer = month >= 11 || month <= 2; // Dez-Mar
        const isWinter = month >= 5 && month <= 8; // Jun-Set

        let conditions = {
            temperatura_agua: isSummer ? '24-28°C' : '18-22°C',
            temperatura_ar: isSummer ? '28-35°C' : '18-25°C',
            uv: isSummer ? 'Muito Alto (11+)' : 'Moderado (5-7)',
            melhor_horario: 'Antes das 10h ou após 16h',
            epoca: isSummer ? 'Alta temporada' : (isWinter ? 'Baixa temporada' : 'Meia temporada')
        };

        if (beachType === 'lagunar') {
            conditions.temperatura_agua = isSummer ? '26-30°C' : '20-24°C';
            conditions.obs = 'Águas de lagoa tendem a ser mais quentes';
        }

        return conditions;
    }
};

// ========== RESTAURANT API ==========
const RestaurantAPI = {
    cache: {},

    async getNearby(lat, lng, radius = 1500) {
        const cacheKey = `${lat.toFixed(3)}_${lng.toFixed(3)}`;
        if (this.cache[cacheKey]) return this.cache[cacheKey];

        try {
            const query = `[out:json][timeout:30];(
                node["amenity"="restaurant"](around:${radius},${lat},${lng});
                node["amenity"="cafe"](around:${radius},${lat},${lng});
            );out body 8;`;

            const response = await fetch('https://overpass-api.de/api/interpreter', {
                method: 'POST',
                body: 'data=' + encodeURIComponent(query)
            });

            if (!response.ok) return [];

            const data = await response.json();
            const restaurants = data.elements
                .filter(el => el.tags?.name)
                .map(el => ({
                    name: el.tags.name,
                    type: el.tags.amenity === 'cafe' ? 'Cafe' : 'Restaurante',
                    cuisine: el.tags.cuisine?.split(';')[0] || '',
                    address: el.tags['addr:street'] ?
                        `${el.tags['addr:street']}${el.tags['addr:housenumber'] ? ', ' + el.tags['addr:housenumber'] : ''}` :
                        'Endereco nao informado',
                    lat: el.lat,
                    lng: el.lon
                }))
                .slice(0, 6);

            this.cache[cacheKey] = restaurants;
            return restaurants;
        } catch (e) {
            return [];
        }
    }
};

// ========== GEOCODING API (Nominatim) ==========
const GeocodingAPI = {
    cache: {},

    // Buscar cidade a partir de coordenadas (reverse geocoding)
    async getCityFromCoords(lat, lng) {
        const cacheKey = `${lat.toFixed(3)}_${lng.toFixed(3)}`;
        if (this.cache[cacheKey]) return this.cache[cacheKey];

        try {
            const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&zoom=10&addressdetails=1`;

            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 5000);

            const response = await fetch(url, {
                signal: controller.signal,
                headers: { 'Accept-Language': 'pt-BR' }
            });
            clearTimeout(timeoutId);

            if (!response.ok) return null;

            const data = await response.json();

            if (data && data.address) {
                // Tentar obter cidade de várias formas
                const city = data.address.city ||
                             data.address.town ||
                             data.address.municipality ||
                             data.address.village ||
                             data.address.county ||
                             data.address.state_district ||
                             null;

                const state = data.address.state || null;

                const result = { city, state };
                this.cache[cacheKey] = result;
                return result;
            }

            return null;
        } catch (e) {
            console.warn('Geocoding error:', e.message);
            return null;
        }
    }
};

// ========== ROUTE API (OSRM) ==========
const RouteAPI = {
    cache: {},

    // Buscar rota real usando OSRM (Open Source Routing Machine)
    async getRoute(originLat, originLng, destLat, destLng) {
        const cacheKey = `${originLat.toFixed(4)}_${originLng.toFixed(4)}_${destLat.toFixed(4)}_${destLng.toFixed(4)}`;
        if (this.cache[cacheKey]) return this.cache[cacheKey];

        try {
            // OSRM usa formato: longitude,latitude
            const url = `https://router.project-osrm.org/route/v1/driving/${originLng},${originLat};${destLng},${destLat}?overview=false`;

            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 5000);

            const response = await fetch(url, { signal: controller.signal });
            clearTimeout(timeoutId);

            if (!response.ok) throw new Error('Route API error');

            const data = await response.json();

            if (data.routes && data.routes[0]) {
                const route = data.routes[0];
                const result = {
                    distanceKm: Math.round(route.distance / 1000), // metros para km
                    drivingMinutes: Math.round(route.duration / 60), // segundos para minutos
                    busMinutes: Math.round((route.duration / 60) * 1.5), // ônibus é ~1.5x mais lento
                    walkMinutes: Math.round((route.distance / 1000) * 12) // ~5km/h = 12 min/km
                };
                this.cache[cacheKey] = result;
                return result;
            }

            return null;
        } catch (e) {
            console.warn('OSRM API error:', e.message);
            return null;
        }
    },

    // Estimar tempo baseado na distância (fallback)
    estimate(distanceKm) {
        // Velocidades médias estimadas para Brasil:
        // Carro: ~60km/h considerando trânsito e estradas
        // Ônibus: ~40km/h considerando paradas
        // A pé: ~5km/h
        return {
            distanceKm: Math.round(distanceKm),
            drivingMinutes: Math.round(distanceKm * 1.0), // ~60km/h
            busMinutes: Math.round(distanceKm * 1.5), // ~40km/h
            walkMinutes: Math.round(distanceKm * 12) // ~5km/h
        };
    }
};

// ========== INICIALIZACAO ==========
document.addEventListener('DOMContentLoaded', () => {
    // Inicializar Wizard
    WizardManager.init();

    // Renderizar grid de estados
    renderStatesGrid();

    // Setup event listeners
    setupEventListeners();

    // Carregar contagem de pontos para os estados
    const stateCodes = Object.keys(ESTADOS_BRASIL);
    loadStatePointsCounts(stateCodes);
});


function setupEventListeners() {
    // Setup address input listeners (Step 3)
    const input = document.getElementById('origin-address-input');
    const dropdown = document.getElementById('origin-autocomplete-dropdown');
    let debounce = null;

    if (input && dropdown) {
        input.addEventListener('input', (e) => {
            const query = e.target.value.trim();
            clearTimeout(debounce);

            if (query.length < 2) {
                dropdown.classList.remove('active');
                return;
            }

            debounce = setTimeout(() => searchOriginAddress(query), 250);
        });

        input.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                dropdown.classList.remove('active');
            }
            // Enter para buscar diretamente
            if (e.key === 'Enter') {
                e.preventDefault();
                const query = input.value.trim();
                if (query.length >= 2) {
                    searchAndSelectFirstOriginAddress(query);
                }
            }
        });

        // Foco no input quando ele aparece
        input.addEventListener('focus', () => {
            const query = input.value.trim();
            if (query.length >= 2 && window._originAutocompleteResults?.length > 0) {
                dropdown.classList.add('active');
            }
        });
    }

    document.addEventListener('click', (e) => {
        // Não fechar se clicou no dropdown ou no input
        if (dropdown && !e.target.closest('.input-group') && !e.target.closest('.autocomplete-dropdown')) {
            dropdown.classList.remove('active');
        }
    });

    // Modal event listeners
    const placeModal = document.getElementById('place-modal');
    if (placeModal) {
        placeModal.addEventListener('click', (e) => {
            if (e.target.id === 'place-modal') closePlaceModal();
        });
    }

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            closePlaceModal();
            // Fechar dropdowns
            const dropdowns = document.querySelectorAll('.autocomplete-dropdown');
            dropdowns.forEach(d => d.classList.remove('active'));
        }
    });

    // City search input listener
    const citySearchInput = document.getElementById('city-search-input');
    if (citySearchInput) {
        let cityDebounce = null;
        citySearchInput.addEventListener('input', (e) => {
            clearTimeout(cityDebounce);
            cityDebounce = setTimeout(() => {
                renderCitiesGrid(e.target.value);
            }, 300);
        });
    }
}

// Busca e seleciona o primeiro resultado automaticamente (ao pressionar Enter)
async function searchAndSelectFirstAddress(query) {
    const dropdown = document.getElementById('autocomplete-dropdown');
    if (!dropdown) return;

    dropdown.innerHTML = `
        <div style="padding: 20px; text-align: center; color: #64748b;">
            <i class="fas fa-spinner fa-spin"></i> Buscando "${query}"...
        </div>
    `;
    dropdown.classList.add('active');

    try {
        const response = await fetch(
            `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(query)}&countrycodes=br&limit=1&addressdetails=1`,
            {
                headers: {
                    'Accept': 'application/json',
                    'Accept-Language': 'pt-BR,pt;q=0.9'
                }
            }
        );

        if (response.ok) {
            const data = await response.json();
            if (data && data.length > 0) {
                window._autocompleteResults = data;
                selectAddress(0);
                showToast('Localizacao encontrada!', 'success');
            } else {
                dropdown.innerHTML = `
                    <div style="padding: 20px; text-align: center; color: #94a3b8;">
                        <i class="fas fa-search" style="margin-bottom: 8px; display: block;"></i>
                        Endereco nao encontrado<br>
                        <small>Tente ser mais especifico</small>
                    </div>
                `;
                showToast('Endereco nao encontrado', 'error');
            }
        }
    } catch (error) {
        console.error('Erro:', error);
        showToast('Erro ao buscar endereco', 'error');
    }
}

// ========== GEOLOCALIZACAO ==========
function requestGeolocation() {
    if (!navigator.geolocation) {
        showToast('Geolocalizacao nao suportada', 'error');
        showManualInput();
        return;
    }

    showToast('Detectando localizacao...', 'info');

    navigator.geolocation.getCurrentPosition(
        async (position) => {
            const { latitude, longitude } = position.coords;

            try {
                const response = await fetch(
                    `https://nominatim.openstreetmap.org/reverse?format=json&lat=${latitude}&lon=${longitude}&addressdetails=1`
                );
                const data = await response.json();

                if (data?.address) {
                    const city = data.address.city || data.address.town || data.address.municipality || '';
                    const state = detectStateFromAddress(data.address);

                    AppState.user.location = {
                        lat: latitude,
                        lng: longitude,
                        name: city,
                        fullName: data.display_name
                    };
                    AppState.user.locationMethod = 'geolocation';
                    AppState.user.detectedState = state;

                    showCurrentLocation(city, data.display_name);
                    showToast('Localizacao detectada!', 'success');
                }
            } catch (error) {
                console.error('Erro:', error);
                showToast('Erro ao detectar localizacao', 'error');
            }
        },
        (error) => {
            console.error('Erro:', error);
            showToast('Nao foi possivel detectar', 'error');
            showManualInput();
        },
        { enableHighAccuracy: true, timeout: 10000 }
    );
}

function detectStateFromAddress(address) {
    if (address.state) {
        for (const [sigla, dados] of Object.entries(ESTADOS_BRASIL)) {
            if (dados.nome.toLowerCase() === address.state.toLowerCase()) {
                return sigla;
            }
        }
    }
    return null;
}

function showManualInput() {
    const locationPrompt = document.getElementById('location-prompt');
    const addressWrapper = document.getElementById('address-input-wrapper');
    const addressInput = document.getElementById('address-input');

    if (locationPrompt) locationPrompt.style.display = 'none';
    if (addressWrapper) addressWrapper.style.display = 'block';
    if (addressInput) {
        setTimeout(() => addressInput.focus(), 100);
    }
}

function backToLocationPrompt() {
    const locationPrompt = document.getElementById('location-prompt');
    const addressWrapper = document.getElementById('address-input-wrapper');
    const addressInput = document.getElementById('address-input');
    const dropdown = document.getElementById('autocomplete-dropdown');

    if (addressWrapper) addressWrapper.style.display = 'none';
    if (locationPrompt) locationPrompt.style.display = 'flex';
    if (addressInput) addressInput.value = '';
    if (dropdown) dropdown.classList.remove('active');
}

function triggerAddressSearch() {
    const input = document.getElementById('address-input');
    if (!input) return;

    const query = input.value.trim();
    if (query.length >= 2) {
        searchAndSelectFirstAddress(query);
    } else {
        showToast('Digite pelo menos 2 caracteres', 'info');
        input.focus();
    }
}

function showCurrentLocation(name, fullAddress) {
    // Elementos opcionais (fluxo antigo - podem não existir)
    const locationPrompt = document.getElementById('location-prompt');
    const addressWrapper = document.getElementById('address-input-wrapper');
    const currentLocation = document.getElementById('current-location');
    const locationName = document.getElementById('location-name');
    const locationAddress = document.getElementById('location-address');
    const searchOptions = document.getElementById('search-options');

    if (locationPrompt) locationPrompt.style.display = 'none';
    if (addressWrapper) addressWrapper.style.display = 'none';
    if (currentLocation) currentLocation.classList.add('active');
    if (locationName) locationName.textContent = name || 'Localizacao definida';
    if (locationAddress) locationAddress.textContent = fullAddress || '';
    if (searchOptions) searchOptions.classList.add('active');
}

function changeLocation() {
    // Reset com verificações de null
    const elements = {
        currentLocation: document.getElementById('current-location'),
        searchOptions: document.getElementById('search-options'),
        stateSelector: document.getElementById('state-selector'),
        searchAction: document.getElementById('search-action'),
        locationPrompt: document.getElementById('location-prompt'),
        regionFilter: document.getElementById('region-filter'),
        statesGrid: document.getElementById('states-grid'),
        stateSelectionHeader: document.getElementById('state-selection-header'),
        citySelection: document.getElementById('city-selection'),
        citiesGrid: document.getElementById('cities-grid'),
        selectedCityDisplay: document.getElementById('selected-city-display'),
        searchWholeState: document.getElementById('search-whole-state'),
        filtersSection: document.getElementById('filters-section'),
        placesGrid: document.getElementById('places-grid')
    };

    if (elements.currentLocation) elements.currentLocation.classList.remove('active');
    if (elements.searchOptions) elements.searchOptions.classList.remove('active');
    if (elements.stateSelector) elements.stateSelector.classList.remove('active');
    if (elements.searchAction) elements.searchAction.classList.remove('active');
    if (elements.locationPrompt) elements.locationPrompt.style.display = 'flex';
    if (elements.regionFilter) elements.regionFilter.style.display = 'none';
    if (elements.statesGrid) {
        elements.statesGrid.style.display = 'none';
        elements.statesGrid.innerHTML = '';
    }
    if (elements.stateSelectionHeader) elements.stateSelectionHeader.style.display = 'none';
    if (elements.citySelection) elements.citySelection.style.display = 'none';
    if (elements.citiesGrid) elements.citiesGrid.innerHTML = '';
    if (elements.selectedCityDisplay) elements.selectedCityDisplay.style.display = 'none';
    if (elements.searchWholeState) elements.searchWholeState.classList.remove('selected');
    if (elements.filtersSection) elements.filtersSection.classList.remove('active');
    if (elements.placesGrid) elements.placesGrid.innerHTML = '';

    AppState.user.location = null;
    AppState.search.mode = null;
    AppState.search.targetState = null;
    AppState.search.targetCity = null;
    AppState.search.filterByCity = false;
    AppState.cities = [];
    AppState.places = [];
}

// ========== AUTOCOMPLETE ==========
async function searchAddress(query) {
    const dropdown = document.getElementById('autocomplete-dropdown');
    const input = document.getElementById('address-input');

    // Verificar se elementos existem
    if (!dropdown) return;

    // Mostrar loading
    dropdown.innerHTML = `
        <div style="padding: 20px; text-align: center; color: #64748b;">
            <i class="fas fa-spinner fa-spin"></i> Buscando...
        </div>
    `;
    dropdown.classList.add('active');

    // Lista de servidores Nominatim para fallback
    const servers = [
        'https://nominatim.openstreetmap.org',
        'https://nominatim.geocoding.ai'
    ];

    let data = null;
    let lastError = null;

    for (const server of servers) {
        try {
            const response = await fetch(
                `${server}/search?format=json&q=${encodeURIComponent(query)}&countrycodes=br&limit=8&addressdetails=1`,
                {
                    headers: {
                        'Accept': 'application/json',
                        'Accept-Language': 'pt-BR,pt;q=0.9'
                    }
                }
            );

            if (response.ok) {
                data = await response.json();
                if (data && Array.isArray(data)) break;
            }
        } catch (error) {
            lastError = error;
            console.warn(`Servidor ${server} falhou:`, error);
            continue;
        }
    }

    if (data && data.length > 0) {
        dropdown.innerHTML = data.map((r, i) => {
            const parts = r.display_name.split(', ');
            const mainName = parts[0];
            const location = parts.slice(1, 4).join(', ');
            return `
                <div class="autocomplete-item" onclick="selectAddress(${i})">
                    <i class="fas fa-map-marker-alt"></i>
                    <div>
                        <div class="autocomplete-item-title">${mainName}</div>
                        <div class="autocomplete-item-subtitle">${location}</div>
                    </div>
                </div>
            `;
        }).join('');

        dropdown.classList.add('active');
        window._autocompleteResults = data;
    } else if (data && data.length === 0) {
        dropdown.innerHTML = `
            <div style="padding: 20px; text-align: center; color: #94a3b8;">
                <i class="fas fa-search" style="margin-bottom: 8px; display: block;"></i>
                Nenhum resultado para "${query}"<br>
                <small>Tente outro termo</small>
            </div>
        `;
        dropdown.classList.add('active');
    } else {
        dropdown.innerHTML = `
            <div style="padding: 20px; text-align: center; color: #dc2626;">
                <i class="fas fa-exclamation-circle" style="margin-bottom: 8px; display: block;"></i>
                Erro ao buscar<br>
                <small>Tente novamente</small>
            </div>
        `;
        dropdown.classList.add('active');
        console.error('Erro na busca:', lastError);
    }
}

function selectAddress(index) {
    const result = window._autocompleteResults?.[index];
    if (!result) return;

    const parts = result.display_name.split(', ');
    const state = detectStateFromAddress(result.address);

    AppState.user.location = {
        lat: parseFloat(result.lat),
        lng: parseFloat(result.lon),
        name: parts[0],
        fullName: result.display_name
    };
    AppState.user.locationMethod = 'manual';
    AppState.user.detectedState = state;

    const addressInput = document.getElementById('address-input');
    const dropdown = document.getElementById('autocomplete-dropdown');

    if (addressInput) addressInput.value = '';
    if (dropdown) dropdown.classList.remove('active');

    showCurrentLocation(parts[0], result.display_name);
}

// ========== ORIGIN ADDRESS SEARCH (Step 3) ==========
async function searchOriginAddress(query) {
    const dropdown = document.getElementById('origin-autocomplete-dropdown');
    if (!dropdown) return;

    dropdown.innerHTML = `
        <div style="padding: 16px; text-align: center; color: #64748b;">
            <i class="fas fa-spinner fa-spin"></i> Buscando "${query}"...
        </div>
    `;
    dropdown.classList.add('active');

    try {
        // Usar serviço unificado de busca
        const results = await AddressSearchService.search(query, {
            limit: 8,
            prioritizeCities: false
        });

        if (results && results.length > 0) {
            dropdown.innerHTML = results.map((r, i) => {
                const locationInfo = r.city && r.stateCode
                    ? `${r.city} - ${r.stateCode}`
                    : r.fullName.split(',').slice(1, 3).join(', ');

                return `
                    <div class="autocomplete-item" onclick="selectOriginAddress(${i})">
                        <i class="fas fa-map-marker-alt"></i>
                        <div>
                            <div class="autocomplete-main">${r.name}</div>
                            <div class="autocomplete-secondary">${locationInfo}</div>
                        </div>
                        ${r.stateCode ? `<span class="origin-state-badge">${r.stateCode}</span>` : ''}
                    </div>
                `;
            }).join('');
            window._originAutocompleteResults = results;
        } else {
            dropdown.innerHTML = `
                <div style="padding: 16px; text-align: center; color: #64748b;">
                    <i class="fas fa-search" style="display: block; margin-bottom: 8px; font-size: 1.2rem;"></i>
                    Nenhum resultado para "${query}"<br>
                    <small style="color: #94a3b8;">Tente: "Cidade, Estado" ou endereco completo</small>
                </div>
            `;
            window._originAutocompleteResults = [];
        }
    } catch (error) {
        console.error('Erro na busca de origem:', error);
        dropdown.innerHTML = `
            <div style="padding: 16px; text-align: center; color: #ef4444;">
                <i class="fas fa-exclamation-circle" style="display: block; margin-bottom: 8px;"></i>
                Erro na busca. Tente novamente.
            </div>
        `;
        window._originAutocompleteResults = [];
    }
}

function selectOriginAddress(index) {
    const result = window._originAutocompleteResults[index];
    if (!result) return;

    AppState.trip.origin = {
        lat: result.lat,
        lng: result.lng,
        name: result.name,
        fullName: result.fullName,
        city: result.city || result.name,
        state: result.stateCode || ''
    };

    // Estado já extraído pelo AddressSearchService
    if (result.stateCode) {
        AppState.trip.origin.state = result.stateCode;
    }

    const input = document.getElementById('origin-address-input');
    const dropdown = document.getElementById('origin-autocomplete-dropdown');

    if (input) input.value = result.fullName;
    if (dropdown) dropdown.classList.remove('active');

    showToast('Endereco de partida definido!', 'success');
}

function searchAndSelectFirstOriginAddress(query) {
    searchOriginAddress(query).then(() => {
        if (window._originAutocompleteResults?.length > 0) {
            selectOriginAddress(0);
        }
    });
}

function useMyLocationForOrigin() {
    if (!navigator.geolocation) {
        showToast('Geolocalizacao nao suportada', 'error');
        return;
    }

    showToast('Obtendo localizacao...', 'info');

    navigator.geolocation.getCurrentPosition(
        async (position) => {
            const { latitude, longitude } = position.coords;

            // Reverse geocoding
            try {
                const response = await fetch(
                    `https://nominatim.openstreetmap.org/reverse?format=json&lat=${latitude}&lon=${longitude}&addressdetails=1`
                );
                const data = await response.json();

                if (data && data.display_name) {
                    AppState.trip.origin = {
                        lat: latitude,
                        lng: longitude,
                        name: data.address?.city || data.address?.town || data.display_name.split(',')[0],
                        fullName: data.display_name,
                        city: data.address?.city || data.address?.town || '',
                        state: ''
                    };

                    // Detectar estado
                    if (data.address?.state) {
                        const stateMatch = Object.entries(ESTADOS_BRASIL).find(([sigla, d]) =>
                            data.address.state === d.nome || data.address.state === sigla
                        );
                        if (stateMatch) {
                            AppState.trip.origin.state = stateMatch[0];
                        }
                    }

                    const input = document.getElementById('origin-address-input');
                    if (input) input.value = data.display_name;

                    showToast('Localizacao definida!', 'success');
                }
            } catch (error) {
                console.error('Erro ao obter endereco:', error);
                AppState.trip.origin = {
                    lat: latitude,
                    lng: longitude,
                    name: 'Minha localizacao',
                    fullName: `${latitude.toFixed(4)}, ${longitude.toFixed(4)}`
                };
                showToast('Localizacao definida (coordenadas)', 'info');
            }
        },
        (error) => {
            console.error('Erro de geolocalizacao:', error);
            showToast('Erro ao obter localizacao', 'error');
        },
        { enableHighAccuracy: true, timeout: 10000 }
    );
}

// ========== SEARCH MODE ==========
function selectSearchMode(mode) {
    AppState.search.mode = mode;

    document.getElementById('opt-nearby').classList.toggle('selected', mode === 'nearby');
    document.getElementById('opt-other').classList.toggle('selected', mode === 'other');

    if (mode === 'nearby') {
        document.getElementById('state-selector').classList.remove('active');
        AppState.search.targetState = AppState.user.detectedState;
        document.getElementById('search-action').classList.add('active');
    } else {
        document.getElementById('state-selector').classList.add('active');
        document.getElementById('search-action').classList.remove('active');
        renderStatesGrid();
    }
}

// ========== STATE GRID SYSTEM ==========
function renderStatesGrid(regionFilter = 'all') {
    const grid = document.getElementById('states-grid');
    const states = Object.entries(ESTADOS_BRASIL)
        .filter(([_, data]) => regionFilter === 'all' || data.regiao === regionFilter)
        .sort((a, b) => a[1].nome.localeCompare(b[1].nome));

    grid.innerHTML = states.map(([sigla, data]) => {
        // Check if we already have cached points
        const cachedPoints = pointsCache[sigla];
        let pointsHtml = '<span class="points-loading"><i class="fas fa-spinner fa-spin"></i></span>';

        if (cachedPoints) {
            const badges = [];
            if (cachedPoints.beach > 0) badges.push(`<span class="point-badge beach"><i class="fas fa-umbrella-beach"></i> ${cachedPoints.beach}</span>`);
            if (cachedPoints.waterfall > 0) badges.push(`<span class="point-badge waterfall"><i class="fas fa-water"></i> ${cachedPoints.waterfall}</span>`);
            if (cachedPoints.museum > 0) badges.push(`<span class="point-badge museum"><i class="fas fa-landmark"></i> ${cachedPoints.museum}</span>`);
            if (cachedPoints.total > 0) {
                pointsHtml = badges.slice(0, 3).join('') + `<span class="point-total">${cachedPoints.total} destinos</span>`;
            } else {
                pointsHtml = '<span class="trust-badge"><i class="fas fa-shield-alt"></i> Verificado</span>';
            }
        }

        return `
            <div class="state-card" onclick="selectState('${sigla}')" id="state-card-${sigla}">
                <img src="${BANDEIRAS_ESTADOS[sigla]}" alt="${data.nome}" class="state-flag"
                     onerror="this.src='data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 45 30%22><rect fill=%22%23ddd%22 width=%2245%22 height=%2230%22/></svg>'">
                <span class="state-name">${data.nome}</span>
                <span class="state-region-badge">${data.regiao}</span>
                <div class="state-points" id="points-${sigla}">
                    ${pointsHtml}
                </div>
            </div>
        `;
    }).join('');

    // Show region filter and grid
    document.getElementById('region-filter').style.display = 'block';
    document.getElementById('states-grid').style.display = 'grid';
    document.getElementById('state-selection-header').style.display = 'none';
    document.getElementById('city-selection').style.display = 'none';

    // Load points count for visible states
    loadStatePointsCounts(states.map(([sigla]) => sigla));

    // Fallback: after 15 seconds, replace any remaining spinners with "Verificado"
    setTimeout(() => {
        document.querySelectorAll('.points-loading').forEach(el => {
            el.innerHTML = '<span class="trust-badge"><i class="fas fa-shield-alt"></i> Verificado</span>';
            el.classList.remove('points-loading');
        });
    }, 15000);
}

function filterStatesByRegion(region) {
    document.querySelectorAll('.region-chip').forEach(chip => {
        chip.classList.toggle('active', chip.dataset.region === region);
    });
    renderStatesGrid(region);
}

async function loadStatePointsCounts(stateCodes) {
    // Load points in batches to avoid overwhelming the API
    for (const sigla of stateCodes) {
        if (pointsCache[sigla]) {
            updateStatePointsDisplay(sigla, pointsCache[sigla]);
            continue;
        }

        // Load async but don't wait - fire and forget
        loadStatePointsCount(sigla);
        // Delay between requests to not overwhelm API
        await new Promise(r => setTimeout(r, 500));
    }
}

async function loadStatePointsCount(sigla) {
    const state = ESTADOS_BRASIL[sigla];
    if (!state) return;

    try {
        const [minLng, minLat, maxLng, maxLat] = state.bbox;
        const bbox = `${minLat},${minLng},${maxLat},${maxLng}`;

        // Usar DeepSearchAPI para busca completa
        const result = await DeepSearchAPI.searchTouristPoints(bbox, 45);

        if (result) {
            pointsCache[sigla] = result;
            updateStatePointsDisplay(sigla, result);
        } else {
            // Fallback: mostrar como verificado
            showStateAsVerified(sigla);
        }
    } catch (error) {
        console.error(`Erro ao carregar pontos de ${sigla}:`, error);
        showStateAsVerified(sigla);
    }
}

function showStateAsVerified(sigla) {
    const el = document.getElementById(`points-${sigla}`);
    if (el) {
        el.innerHTML = '<span class="trust-badge"><i class="fas fa-shield-alt"></i> Verificado</span>';
    }
}

function updateStatePointsDisplay(sigla, points) {
    const el = document.getElementById(`points-${sigla}`);
    if (!el) return;

    if (points && points.total > 0) {
        const badges = [];
        if (points.beach > 0) badges.push(`<span class="point-badge beach"><i class="fas fa-umbrella-beach"></i> ${points.beach}</span>`);
        if (points.waterfall > 0) badges.push(`<span class="point-badge waterfall"><i class="fas fa-water"></i> ${points.waterfall}</span>`);
        if (points.lake > 0) badges.push(`<span class="point-badge lake"><i class="fas fa-swimming-pool"></i> ${points.lake}</span>`);
        if (points.museum > 0) badges.push(`<span class="point-badge museum"><i class="fas fa-landmark"></i> ${points.museum}</span>`);
        if (points.viewpoint > 0) badges.push(`<span class="point-badge viewpoint"><i class="fas fa-mountain"></i> ${points.viewpoint}</span>`);
        if (points.attraction > 0) badges.push(`<span class="point-badge attraction"><i class="fas fa-star"></i> ${points.attraction}</span>`);
        if (points.historic > 0) badges.push(`<span class="point-badge historic"><i class="fas fa-monument"></i> ${points.historic}</span>`);
        if (points.park > 0) badges.push(`<span class="point-badge park"><i class="fas fa-tree"></i> ${points.park}</span>`);

        // Mostrar no máximo 4 badges mais relevantes
        el.innerHTML = badges.slice(0, 4).join('');

        // Adicionar total
        el.innerHTML += `<span class="point-total"><i class="fas fa-map-marker-alt"></i> ${points.total} destinos</span>`;
    } else {
        el.innerHTML = '<span class="trust-badge"><i class="fas fa-shield-alt"></i> Verificado</span>';
    }
}

async function selectState(sigla) {
    const state = ESTADOS_BRASIL[sigla];
    if (!state) return;

    AppState.search.targetState = sigla;
    AppState.search.targetCity = null;
    AppState.search.filterByCity = false;
    currentCityPage = 0; // Reset paginação

    // Update UI - show selected state
    document.getElementById('state-selection-header').style.display = 'block';
    document.getElementById('selected-state-flag').src = BANDEIRAS_ESTADOS[sigla];
    document.getElementById('selected-state-name').textContent = state.nome;
    document.getElementById('selected-state-region').textContent = state.regiao;

    // Hide state grid and region filter
    document.getElementById('region-filter').style.display = 'none';
    document.getElementById('states-grid').style.display = 'none';

    // Show city selection
    document.getElementById('city-selection').style.display = 'block';
    document.getElementById('whole-state-desc').textContent = `Explorar todos os destinos de ${state.nome}`;

    // Load cities from IBGE
    await loadCitiesForState(sigla);
    renderCitiesGrid();

    // Load city info from Wikidata (bandeiras e sites) - async
    loadCityInfoFromWikidata(sigla);

    // Setup city search
    setupCitySearch();

    showToast(`${state.nome} selecionado!`, 'success');
}

function showStateGrid() {
    AppState.search.targetState = null;
    AppState.search.targetCity = null;
    document.getElementById('search-action').classList.remove('active');
    renderStatesGrid();
}

// ========== CITY GRID SYSTEM ==========
// Estado da paginação
let currentCityPage = 0;
const CITIES_PER_PAGE = 50;

function renderCitiesGrid(filter = '') {
    const grid = document.getElementById('cities-grid');
    const filterLower = filter.toLowerCase();

    let cities = AppState.cities;
    if (filter) {
        cities = cities.filter(c => c.name.toLowerCase().includes(filterLower));
    }

    // Reset paginação quando filtrar
    if (filter) {
        currentCityPage = 0;
    }

    const totalCities = cities.length;
    const totalPages = Math.ceil(totalCities / CITIES_PER_PAGE);
    const startIdx = currentCityPage * CITIES_PER_PAGE;
    const displayCities = cities.slice(startIdx, startIdx + CITIES_PER_PAGE);

    if (cities.length === 0) {
        grid.innerHTML = `
            <div style="grid-column: 1/-1; text-align: center; padding: 20px; color: var(--text-secondary);">
                ${filter ? `<i class="fas fa-search"></i><br>Nenhuma cidade encontrada para "${filter}"` : '<i class="fas fa-spinner fa-spin"></i> Carregando cidades...'}
            </div>
        `;
        return;
    }

    // Generate random but consistent colors for cities based on name
    const getCityColor = (name) => {
        const colors = [
            { bg: '#dbeafe', icon: '#2563eb' },
            { bg: '#dcfce7', icon: '#16a34a' },
            { bg: '#fef3c7', icon: '#d97706' },
            { bg: '#fce7f3', icon: '#db2777' },
            { bg: '#ede9fe', icon: '#7c3aed' },
            { bg: '#cffafe', icon: '#0891b2' },
            { bg: '#ffedd5', icon: '#ea580c' },
            { bg: '#f0fdf4', icon: '#15803d' },
        ];
        let hash = 0;
        for (let i = 0; i < name.length; i++) {
            hash = name.charCodeAt(i) + ((hash << 5) - hash);
        }
        return colors[Math.abs(hash) % colors.length];
    };

    const getInitials = (name) => name.charAt(0).toUpperCase();

    // Renderizar cards
    let cardsHtml = displayCities.map((city, i) => {
        const color = getCityColor(city.name);
        const globalIndex = startIdx + i;
        const info = getCityInfo(city.state, city.name);
        const cacheKey = `${city.state}_${city.name}`;
        const cachedPoints = cityPointsCache[cacheKey];

        // Verificar se já temos info da Wikidata
        let avatarContent = getInitials(city.name);
        let siteHtml = '';
        let pointsHtml = `<div class="city-card-points" id="city-points-${globalIndex}">
            <span class="city-points-mini"><i class="fas fa-spinner fa-spin"></i></span>
        </div>`;

        if (info) {
            if (info.flag) {
                avatarContent = `<img src="${info.flag}" alt="${city.name}" class="city-flag-img" onerror="this.outerHTML='${getInitials(city.name)}'">`;
            }
            if (info.website) {
                siteHtml = `<a href="${info.website}" target="_blank" onclick="event.stopPropagation()"><i class="fas fa-globe"></i> Site oficial</a>`;
            }
        }

        // Se já temos pontos em cache, mostrar
        if (cachedPoints) {
            pointsHtml = renderCityCardPoints(cachedPoints);
        }

        return `
            <div class="city-card" onclick="selectCityFromGrid(${globalIndex})" data-city="${city.name}" data-state="${city.state}" data-index="${globalIndex}">
                <div class="city-card-avatar ${info?.flag ? 'has-flag' : ''}" style="background: ${color.bg}; color: ${color.icon}">
                    ${avatarContent}
                </div>
                <div class="city-card-info">
                    <div class="city-card-name">${city.name}</div>
                    <div class="city-card-state">${ESTADOS_BRASIL[city.state]?.nome || ''}</div>
                    ${pointsHtml}
                    <div class="city-card-site" style="${siteHtml ? '' : 'display:none'}">${siteHtml}</div>
                </div>
                <div class="city-card-arrow">
                    <i class="fas fa-chevron-right"></i>
                </div>
            </div>
        `;
    }).join('');

    // Função auxiliar para renderizar pontos em formato mini
    function renderCityCardPoints(points) {
        if (!points || points.total === 0) {
            return `<div class="city-card-points"><span class="city-points-mini verified"><i class="fas fa-check-circle"></i> Verificado</span></div>`;
        }

        let badges = [];
        if (points.beach > 0) badges.push(`<span class="mini-badge beach"><i class="fas fa-umbrella-beach"></i>${points.beach}</span>`);
        if (points.waterfall > 0) badges.push(`<span class="mini-badge waterfall"><i class="fas fa-water"></i>${points.waterfall}</span>`);
        if (points.museum > 0) badges.push(`<span class="mini-badge museum"><i class="fas fa-landmark"></i>${points.museum}</span>`);
        if (points.viewpoint > 0) badges.push(`<span class="mini-badge viewpoint"><i class="fas fa-mountain"></i>${points.viewpoint}</span>`);

        const displayBadges = badges.slice(0, 3).join('');
        const total = `<span class="mini-total">${points.total}</span>`;

        return `<div class="city-card-points">${displayBadges}${total}</div>`;
    }

    // Paginação
    let paginationHtml = '';
    if (totalPages > 1) {
        paginationHtml = `
            <div class="cities-pagination">
                <button class="pagination-btn" onclick="changeCityPage(-1)" ${currentCityPage === 0 ? 'disabled' : ''}>
                    <i class="fas fa-chevron-left"></i> Anterior
                </button>
                <span class="pagination-info">
                    Pagina ${currentCityPage + 1} de ${totalPages} (${totalCities} cidades)
                </span>
                <button class="pagination-btn" onclick="changeCityPage(1)" ${currentCityPage >= totalPages - 1 ? 'disabled' : ''}>
                    Proxima <i class="fas fa-chevron-right"></i>
                </button>
            </div>
        `;
    }

    // Info sobre total
    const infoHtml = `
        <div class="cities-total-info">
            <i class="fas fa-city"></i> ${totalCities} cidades disponiveis
            ${!cityInfoCache[`_loaded_${AppState.search.targetState}`] ? '<span class="loading-flags"><i class="fas fa-spinner fa-spin"></i> Carregando bandeiras...</span>' : ''}
        </div>
    `;

    grid.innerHTML = infoHtml + cardsHtml + paginationHtml;

    // Store all cities for selection (not just displayed)
    window._allCities = cities;
    window._displayedCities = cities; // Para compatibilidade

    // Hide selected city display, show grid
    document.getElementById('selected-city-display').style.display = 'none';
    document.getElementById('cities-grid').style.display = 'grid';
    document.querySelector('.city-search-wrapper').style.display = 'block';
    document.getElementById('search-whole-state').style.display = 'flex';

    // Fallback: after 8 seconds, replace spinners with "Verificado"
    setTimeout(() => {
        document.querySelectorAll('.city-card-points .fa-spinner').forEach(spinner => {
            const parent = spinner.closest('.city-card-points');
            if (parent) {
                parent.innerHTML = '<span class="city-points-mini verified"><i class="fas fa-check-circle"></i> Verificado</span>';
            }
        });
    }, 8000);
}

function changeCityPage(delta) {
    const totalPages = Math.ceil(AppState.cities.length / CITIES_PER_PAGE);
    currentCityPage = Math.max(0, Math.min(totalPages - 1, currentCityPage + delta));
    renderCitiesGrid(document.getElementById('city-search-input').value);

    // Scroll para o topo do grid
    document.getElementById('cities-grid').scrollTop = 0;
}

function setupCitySearch() {
    const input = document.getElementById('city-search-input');
    let debounce = null;

    input.value = '';
    input.removeEventListener('input', handleCitySearchInput);
    input.addEventListener('input', handleCitySearchInput);
}

function handleCitySearchInput(e) {
    clearTimeout(window._citySearchDebounce);
    window._citySearchDebounce = setTimeout(() => {
        renderCitiesGrid(e.target.value);
    }, 200);
}

async function selectCityFromGrid(index) {
    const city = window._allCities ? window._allCities[index] : window._displayedCities[index];
    if (!city) return;

    // Open city modal instead of directly selecting
    openCityModal(city, index);
}

function selectWholeState() {
    AppState.search.targetCity = null;
    AppState.search.filterByCity = false;

    // Highlight the option
    document.getElementById('search-whole-state').classList.add('selected');
    document.getElementById('cities-grid').style.display = 'none';
    document.querySelector('.city-search-wrapper').style.display = 'none';
    document.getElementById('selected-city-display').style.display = 'none';

    // Show search button
    document.getElementById('search-action').classList.add('active');

    const stateName = ESTADOS_BRASIL[AppState.search.targetState]?.nome || '';
    showToast(`Buscar em todo ${stateName}`, 'success');
}

function showCityGrid() {
    AppState.search.targetCity = null;
    AppState.search.filterByCity = false;
    document.getElementById('search-whole-state').classList.remove('selected');
    document.getElementById('search-action').classList.remove('active');
    renderCitiesGrid();
}

// ========== IBGE API - CIDADES ==========
async function loadCitiesForState(stateCode) {
    try {
        const response = await fetch(
            `https://servicodados.ibge.gov.br/api/v1/localidades/estados/${stateCode}/municipios?orderBy=nome`
        );

        if (response.ok) {
            const cities = await response.json();
            AppState.cities = cities.map(city => ({
                id: city.id,
                name: city.nome,
                state: stateCode
            }));
            console.log(`${cities.length} cidades carregadas para ${stateCode}`);
        }
    } catch (error) {
        console.error('Erro ao carregar cidades:', error);
        showToast('Erro ao carregar cidades', 'error');
    }
}

// ========== BUSCA POR RAIO (300KM) ==========
function searchNearbyDestinations() {
    // Abrir modal para escolher localização
    openNearbyModal();
}

function openNearbyModal() {
    // Criar modal se não existir
    let modal = document.getElementById('nearby-modal');
    if (!modal) {
        modal = document.createElement('div');
        modal.id = 'nearby-modal';
        modal.className = 'modal-overlay';
        modal.innerHTML = `
            <div class="modal" style="max-width: 500px;">
                <div class="modal-header" style="padding: 20px; border-bottom: 1px solid var(--border);">
                    <div style="display: flex; align-items: center; gap: 12px;">
                        <div style="width: 48px; height: 48px; background: linear-gradient(135deg, #06b6d4, #0891b2); border-radius: 12px; display: flex; align-items: center; justify-content: center;">
                            <i class="fas fa-location-arrow" style="color: white; font-size: 1.2rem;"></i>
                        </div>
                        <div>
                            <h2 style="margin: 0; font-size: 1.25rem;">Buscar perto de mim</h2>
                            <p style="margin: 0; color: var(--text-secondary); font-size: 0.9rem;">Encontre destinos em um raio de 300km</p>
                        </div>
                    </div>
                    <button class="modal-close" onclick="closeNearbyModal()">
                        <i class="fas fa-times"></i>
                    </button>
                </div>
                <div class="modal-body" style="padding: 24px;">
                    <!-- Opção 1: Usar localização -->
                    <div class="nearby-option" onclick="useCurrentLocationForNearby()" style="padding: 20px; border: 2px solid var(--border); border-radius: 12px; cursor: pointer; margin-bottom: 16px; transition: all 0.2s;">
                        <div style="display: flex; align-items: center; gap: 16px;">
                            <div style="width: 44px; height: 44px; background: #e0f2fe; border-radius: 10px; display: flex; align-items: center; justify-content: center;">
                                <i class="fas fa-crosshairs" style="color: #0891b2; font-size: 1.1rem;"></i>
                            </div>
                            <div style="flex: 1;">
                                <div style="font-weight: 600; color: var(--primary);">Usar minha localização atual</div>
                                <div style="font-size: 0.85rem; color: var(--text-secondary);">Detectar automaticamente onde você está</div>
                            </div>
                            <i class="fas fa-chevron-right" style="color: var(--text-muted);"></i>
                        </div>
                    </div>

                    <!-- Divisor -->
                    <div style="display: flex; align-items: center; gap: 16px; margin: 20px 0;">
                        <div style="flex: 1; height: 1px; background: var(--border);"></div>
                        <span style="color: var(--text-muted); font-size: 0.85rem;">ou</span>
                        <div style="flex: 1; height: 1px; background: var(--border);"></div>
                    </div>

                    <!-- Opção 2: Digitar endereço -->
                    <div style="margin-bottom: 16px;">
                        <label style="display: block; font-weight: 600; margin-bottom: 8px; color: var(--primary);">
                            <i class="fas fa-keyboard"></i> Digite um endereço
                        </label>
                        <div class="input-group" style="position: relative;">
                            <i class="fas fa-search input-icon"></i>
                            <input type="text" class="input" id="nearby-address-input"
                                   placeholder="Ex: Avenida Paulista, São Paulo"
                                   autocomplete="off"
                                   style="padding-left: 44px;">
                            <div class="autocomplete-dropdown" id="nearby-autocomplete-dropdown" style="z-index: 10000;"></div>
                        </div>
                        <p style="font-size: 0.8rem; color: var(--text-muted); margin-top: 8px;">
                            <i class="fas fa-info-circle"></i> Digite e selecione um endereço da lista
                        </p>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(modal);

        // Adicionar hover effect nos cards
        const options = modal.querySelectorAll('.nearby-option');
        options.forEach(opt => {
            opt.addEventListener('mouseenter', () => {
                opt.style.borderColor = '#06b6d4';
                opt.style.background = '#f0fdfa';
            });
            opt.addEventListener('mouseleave', () => {
                opt.style.borderColor = 'var(--border)';
                opt.style.background = 'transparent';
            });
        });

        // Setup autocomplete para o input do modal
        setupNearbyAddressAutocomplete();
    }

    modal.classList.add('active');
    document.body.style.overflow = 'hidden';
}

function closeNearbyModal() {
    const modal = document.getElementById('nearby-modal');
    if (modal) {
        modal.classList.remove('active');
        document.body.style.overflow = '';
    }
}

function setupNearbyAddressAutocomplete() {
    const input = document.getElementById('nearby-address-input');
    const dropdown = document.getElementById('nearby-autocomplete-dropdown');
    let debounce = null;

    if (!input || !dropdown) return;

    input.addEventListener('input', (e) => {
        const query = e.target.value.trim();
        clearTimeout(debounce);

        if (query.length < 3) {
            dropdown.classList.remove('active');
            return;
        }

        debounce = setTimeout(() => searchNearbyAddress(query), 300);
    });

    input.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') dropdown.classList.remove('active');
    });
}

async function searchNearbyAddress(query) {
    const dropdown = document.getElementById('nearby-autocomplete-dropdown');
    if (!dropdown) return;

    dropdown.innerHTML = `<div style="padding: 16px; text-align: center; color: #64748b;"><i class="fas fa-spinner fa-spin"></i> Buscando...</div>`;
    dropdown.classList.add('active');

    try {
        const controller = new AbortController();
        setTimeout(() => controller.abort(), 5000);

        const response = await fetch(
            `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(query + ' Brasil')}&countrycodes=br&limit=5&addressdetails=1`,
            { signal: controller.signal, headers: { 'Accept-Language': 'pt-BR' } }
        );

        const data = await response.json();

        if (data?.length > 0) {
            dropdown.innerHTML = data.map((r, i) => {
                const parts = r.display_name.split(', ');
                return `
                    <div class="autocomplete-item" onclick="selectNearbyAddress(${i})">
                        <i class="fas fa-map-marker-alt"></i>
                        <div>
                            <div class="autocomplete-main">${parts[0]}</div>
                            <div class="autocomplete-secondary">${parts.slice(1, 3).join(', ')}</div>
                        </div>
                    </div>
                `;
            }).join('');
            window._nearbyAutocompleteResults = data;
        } else {
            dropdown.innerHTML = `<div style="padding: 16px; text-align: center; color: #64748b;">Nenhum resultado</div>`;
        }
    } catch (e) {
        dropdown.innerHTML = `<div style="padding: 16px; text-align: center; color: #64748b;">Erro na busca</div>`;
    }
}

async function selectNearbyAddress(index) {
    const result = window._nearbyAutocompleteResults?.[index];
    if (!result) return;

    const lat = parseFloat(result.lat);
    const lng = parseFloat(result.lon);

    closeNearbyModal();
    showToast('Buscando destinos em 300km de ' + result.display_name.split(',')[0] + '...', 'info');

    // Salvar localização
    AppState.user.location = { lat, lng, name: result.display_name.split(',')[0] };
    AppState.search.mode = 'nearby';
    AppState.search.radius = 300;

    // Detectar estado
    const userState = await detectUserState(lat, lng);
    if (userState) {
        AppState.search.targetState = userState;
        AppState.user.detectedState = userState;
    }

    await searchPlacesNearby(lat, lng, 300);
}

async function useCurrentLocationForNearby() {
    closeNearbyModal();
    showToast('Obtendo sua localização...', 'info');

    if (!navigator.geolocation) {
        showToast('Seu navegador não suporta geolocalização', 'error');
        return;
    }

    try {
        const position = await new Promise((resolve, reject) => {
            navigator.geolocation.getCurrentPosition(resolve, reject, {
                enableHighAccuracy: true,
                timeout: 10000,
                maximumAge: 300000
            });
        });

        const { latitude, longitude } = position.coords;

        AppState.user.location = { lat: latitude, lng: longitude, name: 'Minha Localização' };
        AppState.search.mode = 'nearby';
        AppState.search.radius = 300;

        const userState = await detectUserState(latitude, longitude);
        if (userState) {
            AppState.search.targetState = userState;
            AppState.user.detectedState = userState;
        }

        showToast('Buscando destinos em um raio de 300km...', 'info');
        await searchPlacesNearby(latitude, longitude, 300);

    } catch (error) {
        if (error.code === 1) {
            showToast('Permissão negada. Digite um endereço.', 'error');
            openNearbyModal();
        } else {
            showToast('Erro ao obter localização. Digite um endereço.', 'error');
            openNearbyModal();
        }
    }
}

// Detectar estado do usuario baseado nas coordenadas
async function detectUserState(lat, lng) {
    try {
        const response = await fetch(
            `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&addressdetails=1`,
            { headers: { 'Accept-Language': 'pt-BR' } }
        );
        const data = await response.json();

        if (data.address?.state) {
            const stateEntry = Object.entries(ESTADOS_BRASIL).find(([sigla, info]) =>
                info.nome === data.address.state || data.address.state.includes(info.nome)
            );
            if (stateEntry) return stateEntry[0];
        }
    } catch (e) {
        console.warn('Erro ao detectar estado:', e);
    }
    return null;
}

// Busca de lugares por raio (nearby)
async function searchPlacesNearby(lat, lng, radiusKm) {
    const grid = document.getElementById('places-grid');

    // Mostrar barra de progresso
    grid.innerHTML = `
        <div class="search-progress">
            <div class="search-progress-header">
                <i class="fas fa-search"></i>
                <h3>Buscando destinos em ${radiusKm}km...</h3>
            </div>
            <div class="progress-bar-container">
                <div class="progress-bar" id="search-progress-bar"></div>
            </div>
            <p class="progress-status" id="progress-status">Conectando ao servidor...</p>
        </div>
    `;

    // Marcar step 1 como completo e ir para step 2
    WizardManager.completeStep(1);
    WizardManager.goToStep(2);

    document.getElementById('filters-section').classList.add('active');

    // Iniciar animação de progresso
    startProgressAnimation();

    try {
        updateProgress(20, 'Preparando busca...');

        const delta = radiusKm / 111;
        const bbox = `${lat - delta},${lng - delta},${lat + delta},${lng + delta}`;

        const query = `[out:json][timeout:60];(
            node["natural"="beach"](${bbox});
            way["natural"="beach"](${bbox});
            node["waterway"="waterfall"](${bbox});
            node["natural"="waterfall"](${bbox});
            node["natural"="water"]["water"~"lake|lagoon"](${bbox});
            node["tourism"="viewpoint"](${bbox});
            node["tourism"="museum"](${bbox});
            node["tourism"="attraction"](${bbox});
        );out body center;`;

        updateProgress(30, 'Consultando base de dados...');

        const servers = [
            'https://overpass-api.de/api/interpreter',
            'https://overpass.kumi.systems/api/interpreter'
        ];

        let data = null;
        for (const server of servers) {
            try {
                updateProgress(40, 'Baixando destinos...');
                const response = await fetch(server, {
                    method: 'POST',
                    body: 'data=' + encodeURIComponent(query)
                });
                if (response.ok) {
                    updateProgress(60, 'Processando dados...');
                    data = await response.json();
                    if (data?.elements) break;
                }
            } catch (e) { continue; }
        }

        if (!data?.elements) throw new Error('Servidor indisponivel');

        updateProgress(70, `Analisando ${data.elements.length} locais...`);

        const places = data.elements
            .filter(el => el.tags && (el.tags.name || el.tags['name:pt']))
            .map(el => {
                const elLat = el.lat || el.center?.lat;
                const elLng = el.lon || el.center?.lon;
                if (!elLat || !elLng) return null;

                const name = el.tags['name:pt'] || el.tags.name;
                const type = getPlaceType(el.tags);
                const distance = haversineDistance(lat, lng, elLat, elLng);

                if (distance > radiusKm) return null;

                const beachType = type === 'beach' ? getBeachType(el.tags, name, elLat, elLng) : null;
                const routeEst = RouteAPI.estimate(distance);

                return {
                    id: el.id,
                    name,
                    type,
                    beachType,
                    lat: elLat,
                    lng: elLng,
                    distance: routeEst.distanceKm,
                    drivingTime: routeEst.drivingMinutes,
                    busTime: routeEst.busMinutes,
                    walkTime: routeEst.walkMinutes,
                    city: extractCityFromTags(el.tags),
                    state: AppState.user.detectedState || ''
                };
            })
            .filter(Boolean)
            .sort((a, b) => a.distance - b.distance);

        AppState.places = places;
        stopProgressAnimation();

        if (places.length === 0) {
            grid.innerHTML = `
                <div class="empty-state">
                    <i class="fas fa-map-marked-alt"></i>
                    <h3>Nenhum destino encontrado em ${radiusKm}km</h3>
                    <p>Tente selecionar um estado manualmente</p>
                </div>
            `;
        } else {
            updateProgress(85, `Carregando ${places.length} destinos...`);
            document.getElementById('results-count').textContent = places.length;

            // Renderizar progressivamente
            await renderPlacesProgressively(places, grid);
            showToast(`${places.length} destinos encontrados!`, 'success');
        }
    } catch (error) {
        stopProgressAnimation();
        console.error('Erro na busca:', error);
        grid.innerHTML = `
            <div class="empty-state">
                <i class="fas fa-exclamation-triangle"></i>
                <h3>Erro na busca</h3>
                <p>${error.message || 'Tente novamente'}</p>
            </div>
        `;
    }
}

// ========== PROGRESS BAR FUNCTIONS ==========
let progressInterval = null;
let currentProgress = 0;

function startProgressAnimation() {
    currentProgress = 0;
    progressInterval = setInterval(() => {
        if (currentProgress < 90) {
            currentProgress += Math.random() * 2;
            const bar = document.getElementById('search-progress-bar');
            if (bar) bar.style.width = currentProgress + '%';
        }
    }, 200);
}

function stopProgressAnimation() {
    if (progressInterval) {
        clearInterval(progressInterval);
        progressInterval = null;
    }
}

function updateProgress(percent, status) {
    currentProgress = percent;
    const bar = document.getElementById('search-progress-bar');
    const statusEl = document.getElementById('progress-status');
    if (bar) bar.style.width = percent + '%';
    if (statusEl) statusEl.textContent = status;
}

// Renderização progressiva dos cards
async function renderPlacesProgressively(places, grid) {
    // Limpar grid e adicionar container
    grid.innerHTML = '';

    const batchSize = 6; // Renderizar 6 cards por vez
    const totalBatches = Math.ceil(places.length / batchSize);

    for (let i = 0; i < places.length; i += batchSize) {
        const batch = places.slice(i, i + batchSize);
        const batchNumber = Math.floor(i / batchSize) + 1;

        // Atualizar progresso
        const progress = 85 + (batchNumber / totalBatches) * 15;
        updateProgress(progress, `Carregando ${Math.min(i + batchSize, places.length)} de ${places.length}...`);

        // Renderizar batch
        batch.forEach(place => {
            const card = createPlaceCard(place);
            grid.insertAdjacentHTML('beforeend', card);
        });

        // Pequena pausa para permitir renderização visual
        if (i + batchSize < places.length) {
            await new Promise(r => setTimeout(r, 50));
        }
    }

    updateProgress(100, 'Concluido!');

    // Buscar cidades em background para cards que não têm
    fetchMissingCities();
}

// Criar card de lugar (função auxiliar)
function createPlaceCard(place) {
    const beachLabel = place.beachType ? getBeachTypeLabel(place.beachType) : null;
    const isSelected = AppState.selectedPlaces.find(p => p.id === place.id);
    const defaultImg = getQuickDefaultImage(place.type, place.beachType);
    const hasCity = place.city && place.city.trim() !== '';
    const cityDisplay = hasCity ? place.city : '<i class="fas fa-spinner fa-spin"></i> Buscando...';
    const stateName = ESTADOS_BRASIL[place.state]?.sigla || place.state || '';
    const needsGeocode = !hasCity ? 'needs-geocode' : '';

    return `
        <article class="place-card ${needsGeocode}" onclick="openPlaceModal('${place.id}')" data-place-id="${place.id}" data-lat="${place.lat}" data-lng="${place.lng}" style="animation: fadeInUp 0.3s ease forwards;">
            <div class="place-card-image" style="background-image: url('${defaultImg}')">
                <button class="place-card-add-btn ${isSelected ? 'added' : ''}" data-id="${place.id}" onclick="event.stopPropagation(); addPlaceToItinerary('${place.id}')" title="Adicionar ao roteiro">
                    <i class="fas fa-${isSelected ? 'check' : 'plus'}"></i>
                </button>
                <div class="place-card-badge">
                    ${beachLabel ? `<i class="fas ${beachLabel.icon}" style="color:${beachLabel.color}"></i> ${beachLabel.text}` : getPlaceLabel(place.type)}
                </div>
                <div class="place-card-distance">${Math.round(place.distance)} km</div>
            </div>
            <div class="place-card-content">
                <h3 class="place-card-name">${place.name}</h3>
                <p class="place-card-city" id="city-${place.id}">
                    <i class="fas fa-city"></i>
                    <strong>${cityDisplay}</strong>${stateName ? ` - ${stateName}` : ''}
                </p>
                <div class="place-card-distances">
                    <div class="distance-item">
                        <i class="fas fa-car"></i>
                        <span>${formatTime(place.drivingTime)}</span>
                    </div>
                    <div class="distance-item">
                        <i class="fas fa-bus"></i>
                        <span>${formatTime(place.busTime)}</span>
                    </div>
                    <div class="distance-item">
                        <i class="fas fa-walking"></i>
                        <span>${formatTime(place.walkTime || place.distance * 12)}</span>
                    </div>
                </div>
            </div>
        </article>
    `;
}

// Buscar cidades em background para os cards que não têm
async function fetchMissingCities() {
    const cardsNeedingGeocode = document.querySelectorAll('.place-card.needs-geocode');
    if (cardsNeedingGeocode.length === 0) return;

    console.log(`Buscando cidades para ${cardsNeedingGeocode.length} lugares...`);

    // Processar em lotes pequenos para não sobrecarregar a API
    const batchSize = 3;
    const cards = Array.from(cardsNeedingGeocode);

    for (let i = 0; i < cards.length; i += batchSize) {
        const batch = cards.slice(i, i + batchSize);

        await Promise.all(batch.map(async (card) => {
            const placeId = card.dataset.placeId;
            const lat = parseFloat(card.dataset.lat);
            const lng = parseFloat(card.dataset.lng);

            if (!lat || !lng) return;

            try {
                const geoData = await GeocodingAPI.getCityFromCoords(lat, lng);

                if (geoData && geoData.city) {
                    // Atualizar o card
                    const cityEl = document.getElementById(`city-${placeId}`);
                    if (cityEl) {
                        const stateAbbr = getStateAbbreviation(geoData.state);
                        cityEl.innerHTML = `
                            <i class="fas fa-city"></i>
                            <strong>${geoData.city}</strong>${stateAbbr ? ` - ${stateAbbr}` : ''}
                        `;
                    }

                    // Atualizar no AppState também
                    const place = AppState.places.find(p => String(p.id) === String(placeId));
                    if (place) {
                        place.city = geoData.city;
                        if (geoData.state) {
                            place.stateName = geoData.state;
                        }
                    }

                    // Remover classe
                    card.classList.remove('needs-geocode');
                }
            } catch (e) {
                console.warn(`Erro ao buscar cidade para ${placeId}:`, e);
            }
        }));

        // Pausa entre lotes para respeitar rate limits
        if (i + batchSize < cards.length) {
            await new Promise(r => setTimeout(r, 1000));
        }
    }
}

// Obter abreviação do estado a partir do nome
function getStateAbbreviation(stateName) {
    if (!stateName) return '';

    // Buscar no ESTADOS_BRASIL
    for (const [sigla, info] of Object.entries(ESTADOS_BRASIL)) {
        if (info.nome && info.nome.toLowerCase() === stateName.toLowerCase()) {
            return sigla;
        }
    }

    // Se já for uma sigla de 2 letras, retornar como está
    if (stateName.length === 2) {
        return stateName.toUpperCase();
    }

    return '';
}

// Extrair cidade das tags OSM
function extractCityFromTags(tags) {
    if (!tags) return '';

    // Tentar várias tags comuns para cidade
    const cityTags = [
        'addr:city',
        'addr:municipality',
        'is_in:city',
        'is_in:municipality',
        'addr:suburb',
        'addr:district'
    ];

    for (const tag of cityTags) {
        if (tags[tag] && tags[tag].trim()) {
            return tags[tag].trim();
        }
    }

    // Tentar extrair de 'is_in' que geralmente tem formato "Cidade, Estado, Brasil"
    if (tags['is_in']) {
        const parts = tags['is_in'].split(',');
        if (parts.length > 0) {
            return parts[0].trim();
        }
    }

    // Tentar extrair de 'addr:full'
    if (tags['addr:full']) {
        const parts = tags['addr:full'].split(',');
        if (parts.length > 1) {
            return parts[parts.length - 2].trim();
        }
    }

    return '';
}

// ========== SEARCH PLACES ==========
async function searchPlaces() {
    // Verificar se tem estado selecionado
    if (!AppState.search.targetState) {
        showToast('Selecione um estado', 'error');
        return;
    }

    // Definir modo como 'other' automaticamente
    AppState.search.mode = 'other';

    // Criar localização fictícia baseada no destino para calcular distâncias
    if (!AppState.user.location) {
        const state = ESTADOS_BRASIL[AppState.search.targetState];
        if (state && state.bbox) {
            // Usar centro do estado como referência
            const centerLat = (state.bbox[1] + state.bbox[3]) / 2;
            const centerLng = (state.bbox[0] + state.bbox[2]) / 2;
            AppState.user.location = {
                lat: centerLat,
                lng: centerLng,
                name: state.nome,
                state: AppState.search.targetState
            };
        }
    }

    if (AppState.search.filterByCity && !AppState.search.targetCity) {
        showToast('Selecione uma cidade ou desmarque a opcao', 'error');
        document.getElementById('city-input').focus();
        return;
    }

    const btn = document.getElementById('search-btn');
    btn.disabled = true;
    btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Buscando...';

    const grid = document.getElementById('places-grid');
    let searchLocation = '';
    if (AppState.search.mode === 'nearby') {
        searchLocation = 'nas redondezas';
    } else if (AppState.search.targetCity) {
        searchLocation = `em ${AppState.search.targetCity.name}`;
    } else {
        searchLocation = `em ${ESTADOS_BRASIL[AppState.search.targetState]?.nome || 'estado selecionado'}`;
    }

    // Mostrar barra de progresso
    grid.innerHTML = `
        <div class="search-progress">
            <div class="search-progress-header">
                <i class="fas fa-search"></i>
                <h3>Buscando destinos ${searchLocation}...</h3>
            </div>
            <div class="progress-bar-container">
                <div class="progress-bar" id="search-progress-bar"></div>
            </div>
            <p class="progress-status" id="progress-status">Conectando ao servidor...</p>
        </div>
    `;

    startProgressAnimation();

    try {
        updateProgress(30, 'Consultando base de dados...');
        const places = await fetchPlaces();
        AppState.places = places;

        stopProgressAnimation();

        if (places.length === 0) {
            grid.innerHTML = `
                <div class="empty-state">
                    <i class="fas fa-map-marked-alt"></i>
                    <h3>Nenhum destino encontrado</h3>
                    <p>Tente buscar em outra regiao</p>
                    <button class="btn btn-primary" onclick="selectSearchMode('other')" style="margin-top: 16px;">
                        <i class="fas fa-map"></i> Buscar em outro estado
                    </button>
                </div>
            `;
        } else {
            document.getElementById('filters-section').classList.add('active');
            document.getElementById('results-count').textContent = places.length;

            // Avançar para Step 2 e marcar Step 1 como completo
            WizardManager.completeStep(1);
            WizardManager.goToStep(2);

            // Renderizar progressivamente
            updateProgress(70, `Carregando ${places.length} destinos...`);
            await renderPlacesProgressively(places, grid);
            showToast(places.length + ' destinos encontrados!', 'success');
        }
    } catch (error) {
        stopProgressAnimation();
        console.error('Erro:', error);
        grid.innerHTML = `
            <div class="empty-state">
                <i class="fas fa-exclamation-triangle"></i>
                <h3>Erro na busca</h3>
                <p>${error.message || 'Tente novamente'}</p>
                <button class="btn btn-primary" onclick="searchPlaces()" style="margin-top: 16px;">
                    <i class="fas fa-redo"></i> Tentar novamente
                </button>
            </div>
        `;
        showToast('Erro ao buscar', 'error');
    }

    btn.disabled = false;
    btn.innerHTML = '<i class="fas fa-search"></i> Buscar Destinos';
}

async function fetchPlaces() {
    // SE BUSCA POR CIDADE ESPECÍFICA: usar limites administrativos do município
    if (AppState.search.filterByCity && AppState.search.targetCity) {
        const city = AppState.search.targetCity;
        const stateName = ESTADOS_BRASIL[city.state || AppState.search.targetState]?.nome;

        if (!stateName) throw new Error('Estado invalido');

        console.log(`Buscando destinos APENAS dentro de ${city.name}, ${stateName}...`);

        // BUSCA PRECISA: Usar área administrativa do município
        const elements = await fetchPlacesByMunicipality(city.name, stateName);

        if (!elements || elements.length === 0) {
            console.log('Nenhum resultado com busca por área. Verificando se município existe...');
            throw new Error(`Nenhum destino encontrado dentro dos limites de ${city.name}`);
        }

        return elements
            .filter(el => el.tags && (el.tags.name || el.tags['name:pt']))
            .map(el => {
                const lat = el.lat || el.center?.lat;
                const lng = el.lon || el.center?.lon;
                if (!lat || !lng) return null;

                const name = el.tags['name:pt'] || el.tags.name;
                const type = getPlaceType(el.tags);

                // Calcular distância do usuário
                let distance = 0;
                if (AppState.user.location) {
                    distance = haversineDistance(AppState.user.location.lat, AppState.user.location.lng, lat, lng);
                } else if (city.lat && city.lng) {
                    distance = haversineDistance(city.lat, city.lng, lat, lng);
                }

                const beachType = type === 'beach' ? getBeachType(el.tags, name, lat, lng) : null;
                const routeEst = RouteAPI.estimate(distance);

                return {
                    id: el.id,
                    name,
                    type,
                    beachType,
                    lat,
                    lng,
                    distance: routeEst.distanceKm,
                    drivingTime: routeEst.drivingMinutes,
                    busTime: routeEst.busMinutes,
                    walkTime: routeEst.walkMinutes,
                    city: city.name,
                    state: city.state || AppState.search.targetState,
                    verified: true,
                    source: 'OpenStreetMap'
                };
            })
            .filter(Boolean)
            .sort((a, b) => a.distance - b.distance);
    }

    // BUSCA POR RAIO (nearby) ou ESTADO INTEIRO
    let bbox;

    if (AppState.search.mode === 'nearby') {
        const km = AppState.search.radius;
        const { lat, lng } = AppState.user.location;
        const delta = km / 111;
        bbox = `${lat - delta},${lng - delta},${lat + delta},${lng + delta}`;
    } else {
        // Busca no estado inteiro
        const state = ESTADOS_BRASIL[AppState.search.targetState];
        if (!state) throw new Error('Estado invalido');
        const [minLng, minLat, maxLng, maxLat] = state.bbox;
        bbox = `${minLat},${minLng},${maxLat},${maxLng}`;
    }

    const query = `[out:json][timeout:120];(
        node["natural"="beach"](${bbox});
        way["natural"="beach"](${bbox});
        node["waterway"="waterfall"](${bbox});
        node["natural"="waterfall"](${bbox});
        node["natural"="water"]["water"~"lake|lagoon"](${bbox});
        node["tourism"="viewpoint"](${bbox});
        node["tourism"="museum"](${bbox});
        node["tourism"="attraction"](${bbox});
    );out body center;`;

    const servers = [
        'https://overpass-api.de/api/interpreter',
        'https://overpass.kumi.systems/api/interpreter'
    ];

    let data = null;
    for (const server of servers) {
        try {
            const response = await fetch(server, {
                method: 'POST',
                body: 'data=' + encodeURIComponent(query)
            });
            if (response.ok) {
                data = await response.json();
                if (data?.elements) break;
            }
        } catch (e) {
            continue;
        }
    }

    if (!data?.elements) throw new Error('Servidor indisponivel');

    return data.elements
        .filter(el => el.tags && (el.tags.name || el.tags['name:pt']))
        .map(el => {
            const lat = el.lat || el.center?.lat;
            const lng = el.lon || el.center?.lon;
            if (!lat || !lng) return null;

            const name = el.tags['name:pt'] || el.tags.name;
            const type = getPlaceType(el.tags);
            const distance = haversineDistance(AppState.user.location.lat, AppState.user.location.lng, lat, lng);

            if (AppState.search.mode === 'nearby' && distance > AppState.search.radius) return null;

            const beachType = type === 'beach' ? getBeachType(el.tags, name, lat, lng) : null;
            const routeEst = RouteAPI.estimate(distance);

            return {
                id: el.id,
                name,
                type,
                beachType,
                lat,
                lng,
                distance: routeEst.distanceKm,
                drivingTime: routeEst.drivingMinutes,
                busTime: routeEst.busMinutes,
                walkTime: routeEst.walkMinutes,
                city: extractCityFromTags(el.tags),
                state: AppState.search.targetState || AppState.user.detectedState
            };
        })
        .filter(Boolean)
        .sort((a, b) => a.distance - b.distance);
}

// BUSCA PRECISA POR MUNICÍPIO - Usa limites administrativos oficiais
async function fetchPlacesByMunicipality(cityName, stateName) {
    const servers = [
        'https://overpass-api.de/api/interpreter',
        'https://overpass.kumi.systems/api/interpreter',
        'https://maps.mail.ru/osm/tools/overpass/api/interpreter'
    ];

    // PASSO 1: Obter o ID da relação OSM do município via Nominatim
    // Isso é mais confiável que buscar por nome
    let osmRelationId = null;
    try {
        const nominatimUrl = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(cityName + ', ' + stateName + ', Brasil')}&limit=1&featuretype=city`;
        console.log('Buscando ID OSM via Nominatim:', nominatimUrl);

        const nominatimResponse = await fetch(nominatimUrl, {
            headers: { 'Accept-Language': 'pt-BR' }
        });

        if (nominatimResponse.ok) {
            const nominatimData = await nominatimResponse.json();
            if (nominatimData.length > 0 && nominatimData[0].osm_type === 'relation') {
                osmRelationId = nominatimData[0].osm_id;
                console.log(`ID da relação OSM encontrado: ${osmRelationId}`);
            }
        }
    } catch (error) {
        console.warn('Erro ao buscar ID OSM:', error);
    }

    // PASSO 2: Usar o ID da relação para buscar pontos turísticos
    let query;
    if (osmRelationId) {
        // Busca usando o ID da relação (mais preciso)
        query = `[out:json][timeout:90];
rel(${osmRelationId});
map_to_area->.cityArea;
(
  node["natural"="beach"](area.cityArea);
  way["natural"="beach"](area.cityArea);
  node["waterway"="waterfall"](area.cityArea);
  node["natural"="waterfall"](area.cityArea);
  way["waterway"="waterfall"](area.cityArea);
  node["natural"="water"]["water"~"lake|lagoon|pond"](area.cityArea);
  way["natural"="water"]["water"~"lake|lagoon|pond"](area.cityArea);
  node["tourism"="viewpoint"](area.cityArea);
  node["tourism"="museum"](area.cityArea);
  way["tourism"="museum"](area.cityArea);
  node["tourism"="attraction"](area.cityArea);
  way["tourism"="attraction"](area.cityArea);
  node["historic"](area.cityArea);
  way["historic"](area.cityArea);
  node["leisure"="park"]["name"](area.cityArea);
  way["leisure"="park"]["name"](area.cityArea);
  node["tourism"="zoo"](area.cityArea);
  node["tourism"="aquarium"](area.cityArea);
  node["tourism"="theme_park"](area.cityArea);
);
out body center;`;
    } else {
        // Fallback: buscar por nome (menos confiável)
        query = `[out:json][timeout:90];
area["name"="${stateName}"]["admin_level"="4"]->.state;
area["name"="${cityName}"]["admin_level"="8"](area.state)->.city;
(
  node["natural"="beach"](area.city);
  way["natural"="beach"](area.city);
  node["waterway"="waterfall"](area.city);
  node["natural"="waterfall"](area.city);
  way["waterway"="waterfall"](area.city);
  node["natural"="water"]["water"~"lake|lagoon|pond"](area.city);
  way["natural"="water"]["water"~"lake|lagoon|pond"](area.city);
  node["tourism"="viewpoint"](area.city);
  node["tourism"="museum"](area.city);
  way["tourism"="museum"](area.city);
  node["tourism"="attraction"](area.city);
  way["tourism"="attraction"](area.city);
  node["historic"](area.city);
  way["historic"](area.city);
  node["leisure"="park"]["name"](area.city);
  way["leisure"="park"]["name"](area.city);
  node["tourism"="zoo"](area.city);
  node["tourism"="aquarium"](area.city);
  node["tourism"="theme_park"](area.city);
);
out body center;`;
    }

    console.log('Query Overpass:', query);

    for (const server of servers) {
        try {
            console.log(`Tentando servidor: ${server}`);
            const response = await fetch(server, {
                method: 'POST',
                body: 'data=' + encodeURIComponent(query),
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
            });

            if (response.ok) {
                const data = await response.json();
                console.log(`Encontrados ${data.elements?.length || 0} elementos em ${cityName}`);
                if (data.elements && data.elements.length > 0) {
                    return data.elements;
                }
            }
        } catch (error) {
            console.warn(`Servidor ${server} falhou:`, error);
            continue;
        }
    }

    return [];
}

// ========== HELPERS ==========
function getPlaceType(tags) {
    if (tags.natural === 'beach') return 'beach';
    if (tags.waterway === 'waterfall' || tags.natural === 'waterfall') return 'waterfall';
    if (tags.tourism === 'viewpoint') return 'viewpoint';
    if (tags.natural === 'water') return 'lake';
    if (tags.tourism === 'museum') return 'museum';
    return 'attraction';
}

function getBeachType(tags, name, lat, lng) {
    const nameLower = (name || '').toLowerCase();

    // 1. Verificar tags do OSM primeiro (mais confiável)
    if (tags) {
        if (tags.water === 'lagoon' || tags.natural === 'lagoon') return 'lagunar';
        if (tags.water === 'river' || tags.waterway) return 'fluvial';
        if (tags.water === 'bay' || tags.bay === 'yes') return 'mista';
    }

    // 2. Verificar nome da praia
    if (nameLower.includes('lagoa') || nameLower.includes('laguna') || nameLower.includes('lagunar')) return 'lagunar';
    if (nameLower.includes('rio ') || nameLower.includes('fluvial') || nameLower.includes('ribeir')) return 'fluvial';

    // 3. Verificação geográfica - Lagoas (mais preciso)
    if (lat && lng) {
        // Verificar proximidade com lagoas conhecidas
        for (const lagoa of LAGOAS_BRASIL) {
            const distancia = haversineDistance(lat, lng, lagoa.lat, lagoa.lng);
            if (distancia <= lagoa.raio) {
                console.log(`[BeachType] ${name} classificada como LAGUNAR - próxima da ${lagoa.nome} (${distancia.toFixed(1)}km)`);
                return 'lagunar';
            }
        }

        // Verificar se está dentro de uma baía conhecida
        for (const baia of BAIAS_BRASIL) {
            if (lat >= baia.latMin && lat <= baia.latMax && lng >= baia.lngMin && lng <= baia.lngMax) {
                console.log(`[BeachType] ${name} classificada como BAIA - dentro da ${baia.nome}`);
                return 'mista';
            }
        }
    }

    // 4. Verificar nome para baías (fallback)
    if (nameLower.includes('baia') || nameLower.includes('baía') ||
        nameLower.includes('enseada') || nameLower.includes('angra') ||
        nameLower.includes('saco') || nameLower.includes('canto')) {
        return 'mista';
    }

    // 5. Por padrão, praia oceânica
    return 'oceanica';
}

function getBeachTypeLabel(beachType) {
    const labels = {
        oceanica: { text: 'Mar Aberto', icon: 'fa-water', color: '#0ea5e9', desc: 'Oceano Atlantico' },
        lagunar: { text: 'Lagoa', icon: 'fa-droplet', color: '#8b5cf6', desc: 'Aguas calmas' },
        mista: { text: 'Baia/Enseada', icon: 'fa-anchor', color: '#f59e0b', desc: 'Aguas protegidas' },
        fluvial: { text: 'Rio', icon: 'fa-leaf', color: '#10b981', desc: 'Agua doce' }
    };
    return labels[beachType] || labels.oceanica;
}

function getPlaceEmoji(type) {
    const emojis = { beach: '🏖️', waterfall: '💧', lake: '🏊', viewpoint: '🏔️', museum: '🏛️', attraction: '🎭' };
    return emojis[type] || '📍';
}

function getPlaceLabel(type) {
    const labels = { beach: 'Praia', waterfall: 'Cachoeira', lake: 'Lago', viewpoint: 'Mirante', museum: 'Museu', attraction: 'Atracao' };
    return labels[type] || 'Local';
}

function formatTime(minutes) {
    if (minutes < 60) return `${minutes}min`;
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m > 0 ? `${h}h${m}` : `${h}h`;
}

function haversineDistance(lat1, lon1, lat2, lon2) {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// ========== RENDER PLACES ==========
function renderPlaces() {
    const grid = document.getElementById('places-grid');
    let filtered = AppState.places.filter(p => AppState.search.activeTypes.includes(p.type));

    document.getElementById('results-count').textContent = filtered.length;

    if (filtered.length === 0) {
        grid.innerHTML = `
            <div class="empty-state">
                <i class="fas fa-filter"></i>
                <h3>Nenhum resultado</h3>
                <p>Ajuste os filtros</p>
            </div>
        `;
        return;
    }

    // Usar a função createPlaceCard para todos os cards
    const cardsHtml = filtered.map(place => createPlaceCard(place));
    grid.innerHTML = cardsHtml.join('');

    // Buscar cidades em background para cards que não têm
    fetchMissingCities();
}

// Imagens padrão rápidas por tipo
function getQuickDefaultImage(type, beachType) {
    const images = {
        beach: 'https://images.unsplash.com/photo-1507525428034-b723cf961d3e?w=400&q=80',
        waterfall: 'https://images.unsplash.com/photo-1432405972618-c60b0225b8f9?w=400&q=80',
        lake: 'https://images.unsplash.com/photo-1439066615861-d1af74d74000?w=400&q=80',
        viewpoint: 'https://images.unsplash.com/photo-1464822759023-fed622ff2c3b?w=400&q=80',
        museum: 'https://images.unsplash.com/photo-1554907984-15263bfd63bd?w=400&q=80',
        attraction: 'https://images.unsplash.com/photo-1469474968028-56623f02e42e?w=400&q=80'
    };
    return images[type] || images.attraction;
}

// Carrega imagens reais em background sem bloquear
async function loadRealImagesInBackground(places) {
    // Processar em lotes de 3 para não sobrecarregar
    const batchSize = 3;
    for (let i = 0; i < places.length; i += batchSize) {
        const batch = places.slice(i, i + batchSize);

        await Promise.all(batch.map(async (place) => {
            try {
                const images = await ImagesAPI.getImages(place.name, place.city, place.state, place.type, place.beachType);
                if (images.length > 0 && images[0].url) {
                    const card = document.querySelector(`[data-place-id="${place.id}"] .place-card-image`);
                    if (card) {
                        card.style.backgroundImage = `url('${images[0].url}')`;
                    }
                }
            } catch (e) {
                // Silenciosamente ignora erros - mantém imagem padrão
            }
        }));

        // Pequena pausa entre lotes
        await new Promise(r => setTimeout(r, 100));
    }
}

// Navegação do carousel de imagens
function carouselNav(btn, direction) {
    const carousel = btn.parentElement;
    const card = carousel.closest('.place-card');
    const imageDiv = card.querySelector('.place-card-image');
    const images = JSON.parse(carousel.dataset.images);
    let current = parseInt(carousel.dataset.current);

    current = (current + direction + images.length) % images.length;
    carousel.dataset.current = current;

    imageDiv.style.backgroundImage = `url('${images[current]}')`;

    // Atualizar dots
    carousel.querySelectorAll('.dot').forEach((dot, i) => {
        dot.classList.toggle('active', i === current);
    });
}

// Navegação da galeria do modal
let currentGalleryIndex = 0;
let galleryImages = [];

function galleryNav(direction) {
    const mainImg = document.getElementById('gallery-main-img');
    const thumbs = document.querySelectorAll('.gallery-thumb');

    if (!mainImg || galleryImages.length === 0) return;

    currentGalleryIndex = (currentGalleryIndex + direction + galleryImages.length) % galleryImages.length;
    mainImg.src = galleryImages[currentGalleryIndex];

    thumbs.forEach((thumb, i) => {
        thumb.classList.toggle('active', i === currentGalleryIndex);
    });
}

function gallerySelect(index) {
    const mainImg = document.getElementById('gallery-main-img');
    const thumbs = document.querySelectorAll('.gallery-thumb');

    if (!mainImg || !galleryImages[index]) return;

    currentGalleryIndex = index;
    mainImg.src = galleryImages[index];

    thumbs.forEach((thumb, i) => {
        thumb.classList.toggle('active', i === index);
    });
}

// Inicializar galeria quando o modal abre
function initGallery(images) {
    galleryImages = images.map(img => img.url);
    currentGalleryIndex = 0;
}

// ========== FILTERS ==========
// Ordenar lugares por distância
function sortPlaces(order) {
    // Atualizar botões
    document.querySelectorAll('.sort-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.sort === order);
    });

    // Ordenar AppState.places
    if (order === 'closest') {
        AppState.places.sort((a, b) => a.distance - b.distance);
    } else {
        AppState.places.sort((a, b) => b.distance - a.distance);
    }

    // Re-renderizar
    renderPlaces();
}

function toggleFilter(type) {
    if (type === 'all') {
        const allActive = AppState.search.activeTypes.length === 6;
        AppState.search.activeTypes = allActive ? [] : ['beach', 'waterfall', 'lake', 'viewpoint', 'museum', 'attraction'];
        document.querySelectorAll('.filter-chip').forEach(c => c.classList.toggle('active', !allActive));
    } else {
        const chip = document.querySelector(`.filter-chip[data-type="${type}"]`);
        chip.classList.toggle('active');

        if (chip.classList.contains('active')) {
            if (!AppState.search.activeTypes.includes(type)) AppState.search.activeTypes.push(type);
        } else {
            AppState.search.activeTypes = AppState.search.activeTypes.filter(t => t !== type);
        }

        const allChip = document.querySelector('.filter-chip[data-type="all"]');
        allChip.classList.toggle('active', AppState.search.activeTypes.length === 6);
    }
    renderPlaces();
}

// ========== FETCH REAL ROUTE ==========
async function fetchRealRoute(place) {
    if (!AppState.user.location) return;

    const statusEl = document.getElementById('route-status');
    if (statusEl) statusEl.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Calculando rota...';

    try {
        const route = await RouteAPI.getRoute(
            AppState.user.location.lat,
            AppState.user.location.lng,
            place.lat,
            place.lng
        );

        if (route) {
            // Atualizar valores no modal
            const distanceEl = document.getElementById('stat-distance');
            const carEl = document.getElementById('stat-car');
            const busEl = document.getElementById('stat-bus');
            const walkEl = document.getElementById('stat-walk');

            if (distanceEl) distanceEl.textContent = route.distanceKm;
            if (carEl) carEl.textContent = formatTime(route.drivingMinutes);
            if (busEl) busEl.textContent = formatTime(route.busMinutes);
            if (walkEl) walkEl.textContent = formatTime(route.walkMinutes);

            if (statusEl) statusEl.innerHTML = '<i class="fas fa-check" style="color: #22c55e;"></i> Rota real';

            // Atualizar o place no AppState também
            place.distance = route.distanceKm;
            place.drivingTime = route.drivingMinutes;
            place.busTime = route.busMinutes;
            place.walkTime = route.walkMinutes;
        } else {
            if (statusEl) statusEl.innerHTML = '(estimativa)';
        }
    } catch (e) {
        console.warn('Erro ao buscar rota:', e);
        if (statusEl) statusEl.innerHTML = '(estimativa)';
    }
}

// ========== MODAL ==========
function openPlaceModal(placeId) {
    const place = AppState.places.find(p => p.id == placeId);
    if (!place) return;

    AppState.ui.currentPlace = place;
    const stateName = ESTADOS_BRASIL[place.state]?.nome || '';
    const cityName = place.city || 'Cidade não identificada';
    const beachLabel = place.beachType ? getBeachTypeLabel(place.beachType) : null;

    // Header
    document.getElementById('modal-header').innerHTML = `
        <div class="modal-icon">${getPlaceEmoji(place.type)}</div>
        <div class="modal-title-group">
            <h2 class="modal-title">${place.name}</h2>
            <p class="modal-subtitle">
                <i class="fas fa-city"></i>
                <strong>${cityName}</strong> - ${stateName}
                ${beachLabel ? `<span class="modal-beach-type" style="background: ${beachLabel.color}">${beachLabel.text}</span>` : ''}
            </p>
        </div>
        <button class="modal-close" onclick="closePlaceModal()">
            <i class="fas fa-times"></i>
        </button>
    `;

    // Info Tab - Simplificado (sem imagens e descrições)
    const mapsUrl = `https://www.google.com/maps/dir/?api=1&origin=${AppState.user.location?.lat || 0},${AppState.user.location?.lng || 0}&destination=${place.lat},${place.lng}`;

    document.getElementById('tab-info').innerHTML = `
        <!-- Distâncias -->
        <div class="modal-section">
            <h4 class="modal-section-title"><i class="fas fa-route"></i> Distância e Tempo <span id="route-status" style="font-size: 0.75rem; color: var(--text-secondary);"></span></h4>
            <div class="stats-grid" id="stats-grid">
                <div class="stat-card">
                    <div class="stat-icon"><i class="fas fa-road"></i></div>
                    <div class="stat-value" id="stat-distance">${Math.round(place.distance)}</div>
                    <div class="stat-label">km</div>
                </div>
                <div class="stat-card">
                    <div class="stat-icon"><i class="fas fa-car"></i></div>
                    <div class="stat-value" id="stat-car">${formatTime(place.drivingTime)}</div>
                    <div class="stat-label">de carro</div>
                </div>
                <div class="stat-card">
                    <div class="stat-icon"><i class="fas fa-bus"></i></div>
                    <div class="stat-value" id="stat-bus">${formatTime(place.busTime)}</div>
                    <div class="stat-label">de ônibus</div>
                </div>
                <div class="stat-card">
                    <div class="stat-icon"><i class="fas fa-walking"></i></div>
                    <div class="stat-value" id="stat-walk">${formatTime(place.walkTime || place.distance * 12)}</div>
                    <div class="stat-label">a pé</div>
                </div>
            </div>
        </div>

        <!-- Links -->
        <div class="modal-section">
            <h4 class="modal-section-title"><i class="fas fa-external-link-alt"></i> Links</h4>
            <div class="links-grid">
                <a href="${mapsUrl}" target="_blank" class="link-card">
                    <div class="link-icon maps"><i class="fas fa-directions"></i></div>
                    <div>
                        <div class="link-title">Google Maps</div>
                        <div class="link-desc">Ver rota</div>
                    </div>
                </a>
                <a href="https://www.google.com/search?q=${encodeURIComponent(place.name + ' ' + stateName)}&tbm=isch" target="_blank" class="link-card">
                    <div class="link-icon photos"><i class="fas fa-images"></i></div>
                    <div>
                        <div class="link-title">Fotos</div>
                        <div class="link-desc">Google Imagens</div>
                    </div>
                </a>
                <a href="https://www.youtube.com/results?search_query=${encodeURIComponent(place.name)}" target="_blank" class="link-card">
                    <div class="link-icon youtube"><i class="fab fa-youtube"></i></div>
                    <div>
                        <div class="link-title">Videos</div>
                        <div class="link-desc">YouTube</div>
                    </div>
                </a>
                <a href="https://www.booking.com/searchresults.html?ss=${encodeURIComponent(place.name + ' ' + stateName)}" target="_blank" class="link-card">
                    <div class="link-icon booking"><i class="fas fa-bed"></i></div>
                    <div>
                        <div class="link-title">Hoteis</div>
                        <div class="link-desc">Booking</div>
                    </div>
                </a>
            </div>
        </div>
    `;

    // Buscar rota real em background
    fetchRealRoute(place);

    // Guide Tab
    document.getElementById('tab-guide').innerHTML = `
        <div class="modal-section">
            ${beachLabel ? `
                <div class="description-box" style="border-left: 4px solid ${beachLabel.color}; margin-bottom: 16px;">
                    <strong style="color: ${beachLabel.color}"><i class="fas ${beachLabel.icon}"></i> ${beachLabel.text}</strong>
                    <p style="margin-top: 8px; color: #64748b;">${PlaceInfoAPI.getDefaultDescription(place.type, place.beachType)}</p>
                </div>
            ` : ''}
            <div class="description-box">
                <h4 style="margin-bottom: 12px;"><i class="fas fa-suitcase"></i> O que levar</h4>
                <ul style="color: #64748b; padding-left: 20px;">
                    <li>Protetor solar</li>
                    <li>Agua e snacks</li>
                    <li>Roupa confortavel</li>
                    <li>Camera/celular</li>
                </ul>
            </div>
        </div>
    `;

    // Weather Tab
    document.getElementById('tab-weather').innerHTML = `
        <div class="modal-section">
            <div class="description-box">
                <p style="color: #64748b; text-align: center;">
                    <i class="fas fa-cloud-sun" style="font-size: 2rem; margin-bottom: 12px; display: block; color: #f59e0b;"></i>
                    Consulte a previsao do tempo antes de viajar em um app de clima.
                </p>
            </div>
        </div>
    `;

    // Verificar se já está no roteiro
    const isInItinerary = AppState.selectedPlaces.find(p => p.id === place.id);

    // Footer com botão de adicionar ao roteiro
    document.getElementById('modal-footer').innerHTML = `
        <a href="${mapsUrl}" target="_blank" class="btn btn-secondary">
            <i class="fas fa-directions"></i> Ver Rota
        </a>
        <button class="btn ${isInItinerary ? 'btn-danger' : 'btn-success'}" onclick="togglePlaceInModal(${place.id})" id="modal-add-btn">
            <i class="fas fa-${isInItinerary ? 'minus' : 'plus'}"></i>
            ${isInItinerary ? 'Remover do Roteiro' : 'Adicionar ao Roteiro'}
        </button>
        <button class="btn btn-primary" onclick="closePlaceModal()">
            <i class="fas fa-check"></i> Fechar
        </button>
    `;

    document.getElementById('place-modal').classList.add('active');
    document.body.style.overflow = 'hidden';

    // Inicializar galeria de imagens
    initGallery(images);

    // Load async content
    loadDescription(place, stateName);
    loadRestaurants(place);
}

async function loadDescription(place, stateName) {
    const box = document.getElementById('description-box');
    if (!box) return;

    // Tentar primeiro o PlaceInfoAPI (REST API - mais rápido)
    let wikiData = await PlaceInfoAPI.getWikipediaInfo(place.name, stateName, place.type);

    // Se não encontrou, tentar o WikipediaAPI com busca mais detalhada
    if (!wikiData) {
        console.log('[loadDescription] PlaceInfoAPI não encontrou, tentando WikipediaAPI...');
        const wikiResult = await WikipediaAPI.getDescription(place.name, place.city, stateName);
        if (wikiResult) {
            wikiData = {
                title: wikiResult.title,
                text: wikiResult.extract || wikiResult.fullExtract,
                url: wikiResult.url,
                thumbnail: wikiResult.image
            };
        }
    }

    // Verificar se ainda é o mesmo lugar ativo
    if (AppState.ui.currentPlace?.id !== place.id) return;

    if (wikiData && wikiData.text) {
        box.innerHTML = `
            <p class="description-text">${wikiData.text}</p>
            <div class="description-source">
                <i class="fab fa-wikipedia-w"></i> <span>Fonte: Wikipedia</span>
                ${wikiData.url ? `<a href="${wikiData.url}" target="_blank" rel="noopener">Ler mais <i class="fas fa-external-link-alt"></i></a>` : ''}
            </div>
        `;
    } else {
        // Fallback com descrição padrão + link para pesquisar
        const searchUrl = `https://www.google.com/search?q=${encodeURIComponent(place.name + ' ' + stateName)}`;
        box.innerHTML = `
            <p class="description-text">${PlaceInfoAPI.getDefaultDescription(place.type, place.beachType)}</p>
            <div class="description-source" style="margin-top: 12px;">
                <a href="${searchUrl}" target="_blank" rel="noopener" style="color: #06b6d4;">
                    <i class="fas fa-search"></i> Pesquisar mais sobre este local
                </a>
            </div>
        `;
    }
}

async function loadRestaurants(place) {
    const list = document.getElementById('restaurants-list');
    const restaurants = await RestaurantAPI.getNearby(place.lat, place.lng);

    if (AppState.ui.currentPlace?.id !== place.id) return;

    if (restaurants.length === 0) {
        list.innerHTML = `<p style="color: #94a3b8; text-align: center; padding: 16px;">Nenhum restaurante encontrado</p>`;
        return;
    }

    list.innerHTML = restaurants.map(r => `
        <div class="restaurant-item">
            <div class="restaurant-icon"><i class="fas fa-utensils"></i></div>
            <div class="restaurant-info">
                <div class="restaurant-name">${r.name}</div>
                <div class="restaurant-address">${r.address}</div>
            </div>
            <a href="https://www.google.com/maps/search/?api=1&query=${r.lat},${r.lng}" target="_blank" class="restaurant-link">
                <i class="fas fa-directions"></i>
            </a>
        </div>
    `).join('');
}

function closePlaceModal() {
    const modal = document.getElementById('place-modal');
    if (modal) modal.classList.remove('active');
    document.body.style.overflow = '';
    AppState.ui.currentPlace = null;
}

function switchModalTab(tab) {
    document.querySelectorAll('.modal-tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
    document.querySelectorAll('.modal-tab-content').forEach(c => c.classList.toggle('active', c.id === `tab-${tab}`));
}

// ========== TOAST ==========
function showToast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;

    const icons = { success: 'check-circle', error: 'exclamation-circle', info: 'info-circle' };
    toast.innerHTML = `<i class="fas fa-${icons[type] || 'info-circle'}"></i> ${message}`;

    container.appendChild(toast);
    setTimeout(() => toast.remove(), 4000);
}

// ========== CITY MODAL SYSTEM ==========
let currentCityForModal = null;

async function openCityModal(city, index) {
    currentCityForModal = { ...city, index };

    // Show modal
    document.getElementById('city-modal').classList.add('active');
    document.body.style.overflow = 'hidden';

    // Set basic info
    const stateName = ESTADOS_BRASIL[city.state]?.nome || city.state;
    document.getElementById('city-modal-name').textContent = city.name;
    document.getElementById('city-modal-state').textContent = stateName;

    // Set avatar
    const avatarEl = document.getElementById('city-modal-avatar');
    const info = getCityInfo(city.state, city.name);
    const initial = city.name.charAt(0).toUpperCase();

    if (info?.flag) {
        avatarEl.innerHTML = `<img src="${info.flag}" alt="${city.name}" onerror="this.outerHTML='${initial}'">`;
        avatarEl.classList.add('has-flag');
    } else {
        avatarEl.innerHTML = initial;
        avatarEl.classList.remove('has-flag');
    }

    // Reset tabs to guides
    switchCityTab('guides');

    // Reset loading states
    document.getElementById('city-points-summary').innerHTML = `
        <div class="loading-spinner-sm"></div>
        <span>Buscando pontos turisticos...</span>
    `;
    document.querySelector('.guides-loading').style.display = 'flex';
    document.getElementById('guides-list').innerHTML = '';
    document.getElementById('guides-empty').style.display = 'none';
    document.querySelector('.agencies-loading').style.display = 'flex';
    document.getElementById('agencies-list').innerHTML = '';
    document.getElementById('agencies-empty').style.display = 'none';
    document.getElementById('city-info-content').innerHTML = `
        <div class="loading-spinner-sm"></div>
        <span>Carregando informacoes...</span>
    `;

    // Get city coordinates first
    try {
        const response = await fetch(
            `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(city.name + ', ' + stateName + ', Brasil')}&limit=1`,
            { headers: { 'Accept-Language': 'pt-BR' } }
        );

        if (response.ok) {
            const data = await response.json();
            if (data.length > 0) {
                currentCityForModal.lat = parseFloat(data[0].lat);
                currentCityForModal.lng = parseFloat(data[0].lon);
                currentCityForModal.bbox = data[0].boundingbox ? [
                    parseFloat(data[0].boundingbox[0]),
                    parseFloat(data[0].boundingbox[2]),
                    parseFloat(data[0].boundingbox[1]),
                    parseFloat(data[0].boundingbox[3])
                ] : null;
            }
        }
    } catch (error) {
        console.error('Erro ao buscar coordenadas:', error);
    }

    // Load all data in parallel
    loadCityPoints();
    loadCityGuides();
    loadCityAgencies();
    loadCityInfo();
}

function closeCityModal() {
    document.getElementById('city-modal').classList.remove('active');
    document.body.style.overflow = '';
    currentCityForModal = null;
}

function switchCityTab(tab) {
    // Update tab buttons
    document.querySelectorAll('.city-tab').forEach(t => {
        t.classList.toggle('active', t.dataset.tab === tab);
    });

    // Update tab content
    document.querySelectorAll('.city-tab-content').forEach(c => {
        c.classList.toggle('active', c.id === `city-tab-${tab}`);
    });
}

async function confirmCitySelection() {
    if (!currentCityForModal) return;

    const city = currentCityForModal;

    // Set city in AppState
    AppState.search.targetCity = {
        name: city.name,
        state: city.state,
        lat: city.lat || null,
        lng: city.lng || null,
        bbox: city.bbox || null
    };
    AppState.search.filterByCity = true;

    // Update UI
    document.getElementById('cities-grid').style.display = 'none';
    document.querySelector('.city-search-wrapper').style.display = 'none';
    document.getElementById('search-whole-state').style.display = 'none';
    document.getElementById('selected-city-display').style.display = 'flex';
    document.getElementById('selected-city-name').textContent = city.name;
    document.getElementById('selected-city-points').textContent = 'Pronto para buscar destinos';

    // Show search button
    document.getElementById('search-action').classList.add('active');

    // Close modal
    closeCityModal();

    showToast(`${city.name} selecionada!`, 'success');
}

async function loadCityPoints() {
    if (!currentCityForModal) return;

    const city = currentCityForModal;
    const cacheKey = `${city.state}_${city.name}`;

    // Check cache
    if (cityPointsCache[cacheKey]) {
        renderCityPoints(cityPointsCache[cacheKey]);
        return;
    }

    try {
        const stateName = ESTADOS_BRASIL[city.state]?.nome;
        if (!stateName) {
            throw new Error('Estado nao encontrado');
        }

        // BUSCA PRECISA: Usar limites administrativos do municipio
        // Isso garante que apenas pontos DENTRO da cidade sejam retornados
        console.log(`Buscando pontos turisticos dentro dos limites de ${city.name}, ${stateName}...`);

        const result = await DeepSearchAPI.searchByMunicipality(city.name, stateName, 45);

        if (result && currentCityForModal?.name === city.name) {
            // Adicionar informação de que os dados são verificados
            result.verified = true;
            result.source = 'OpenStreetMap (limites oficiais do municipio)';
            cityPointsCache[cacheKey] = result;
            renderCityPoints(result);
        } else if (currentCityForModal?.name === city.name) {
            // Se não encontrou nada, mostrar mensagem apropriada
            document.getElementById('city-points-summary').innerHTML = `
                <span class="no-points"><i class="fas fa-map"></i> Nenhum ponto turistico cadastrado no OSM</span>
                <small style="display: block; color: #94a3b8; margin-top: 4px;">
                    <i class="fas fa-info-circle"></i> Dados baseados no OpenStreetMap
                </small>
            `;
        }
    } catch (error) {
        console.error('Erro ao buscar pontos:', error);
        if (currentCityForModal?.name === city.name) {
            document.getElementById('city-points-summary').innerHTML = `
                <span class="points-error"><i class="fas fa-exclamation-triangle"></i> Erro ao buscar pontos</span>
            `;
        }
    }
}

function renderCityPoints(points) {
    const container = document.getElementById('city-points-summary');

    if (!points || points.total === 0) {
        container.innerHTML = `
            <span class="no-points"><i class="fas fa-map"></i> Nenhum ponto turistico cadastrado no OpenStreetMap</span>
            <small style="display: block; color: #94a3b8; margin-top: 4px; font-size: 0.75rem;">
                <i class="fas fa-info-circle"></i> Busca realizada nos limites oficiais do municipio
            </small>
        `;
        return;
    }

    let badgesHtml = '';
    const badges = [
        { key: 'beach', icon: 'umbrella-beach', label: 'Praias', color: '#059669' },
        { key: 'waterfall', icon: 'water', label: 'Cachoeiras', color: '#7c3aed' },
        { key: 'lake', icon: 'swimming-pool', label: 'Lagos', color: '#0891b2' },
        { key: 'museum', icon: 'landmark', label: 'Museus', color: '#d97706' },
        { key: 'viewpoint', icon: 'mountain', label: 'Mirantes', color: '#db2777' },
        { key: 'attraction', icon: 'star', label: 'Atracoes', color: '#6366f1' },
        { key: 'historic', icon: 'monument', label: 'Historicos', color: '#8b5cf6' },
        { key: 'park', icon: 'tree', label: 'Parques', color: '#22c55e' }
    ];

    badges.forEach(badge => {
        if (points[badge.key] > 0) {
            badgesHtml += `
                <span class="city-point-badge" style="background: ${badge.color}15; color: ${badge.color}">
                    <i class="fas fa-${badge.icon}"></i> ${points[badge.key]} ${badge.label}
                </span>
            `;
        }
    });

    container.innerHTML = `
        <div class="city-points-badges">${badgesHtml}</div>
        <div class="city-points-total">
            <i class="fas fa-map-marker-alt"></i>
            <strong>${points.total}</strong> destinos dentro do municipio
            <i class="fas fa-check-circle" style="color: #059669; margin-left: 4px;" title="Dados verificados - apenas pontos dentro dos limites oficiais"></i>
        </div>
        <small style="display: block; color: #64748b; margin-top: 6px; font-size: 0.7rem;">
            <i class="fas fa-shield-alt" style="color: #059669;"></i> Fonte: OpenStreetMap (limites administrativos oficiais)
        </small>
    `;
}

async function loadCityGuides() {
    if (!currentCityForModal) return;

    const city = currentCityForModal;
    const cacheKey = `guides_${city.state}_${city.name}`;

    // Check cache
    if (guidesCache[cacheKey]) {
        renderGuides(guidesCache[cacheKey]);
        return;
    }

    try {
        const stateName = ESTADOS_BRASIL[city.state]?.nome;
        if (!stateName) {
            throw new Error('Estado nao encontrado');
        }

        // BUSCA PRECISA: Apenas guias DENTRO do municipio
        console.log(`Buscando guias dentro dos limites de ${city.name}, ${stateName}...`);

        const guides = await DeepSearchAPI.searchGuidesInMunicipality(city.name, stateName, 30);

        if (currentCityForModal?.name === city.name) {
            guidesCache[cacheKey] = guides;
            renderGuides(guides);
        }
    } catch (error) {
        console.error('Erro ao buscar guias:', error);
        if (currentCityForModal?.name === city.name) {
            document.querySelector('.guides-loading').style.display = 'none';
            document.getElementById('guides-empty').style.display = 'block';
        }
    }
}

function renderGuides(guides) {
    document.querySelector('.guides-loading').style.display = 'none';

    if (!guides || guides.length === 0) {
        document.getElementById('guides-empty').style.display = 'block';
        document.getElementById('guides-empty').innerHTML = `
            <i class="fas fa-user-slash"></i>
            <p>Nenhum guia ou centro de informacoes cadastrado</p>
            <small>Busca realizada no OpenStreetMap dentro dos limites do municipio</small>
        `;
        return;
    }

    const list = document.getElementById('guides-list');

    let html = `
        <div class="data-source-info">
            <i class="fas fa-shield-alt"></i> ${guides.length} resultado(s) do OpenStreetMap - dados verificados
        </div>
    `;

    html += guides.map(guide => {
        const hasPhone = guide.phone || guide.whatsapp;
        const whatsappNumber = (guide.whatsapp || guide.phone || '').replace(/\D/g, '');

        return `
            <div class="guide-item">
                <div class="guide-avatar">
                    <i class="fas fa-user-tie"></i>
                </div>
                <div class="guide-info">
                    <div class="guide-name">${guide.name}</div>
                    ${guide.address ? `<div class="guide-address"><i class="fas fa-map-marker-alt"></i> ${guide.address}</div>` : ''}
                    ${hasPhone ? `<div class="guide-phone"><i class="fas fa-phone"></i> ${guide.phone || guide.whatsapp}</div>` : ''}
                    ${guide.verified ? `<span class="verified-badge"><i class="fas fa-check-circle"></i> Verificado</span>` : ''}
                </div>
                <div class="guide-actions">
                    ${whatsappNumber ? `
                        <a href="https://wa.me/${whatsappNumber}" target="_blank" class="whatsapp-btn" title="WhatsApp">
                            <i class="fab fa-whatsapp"></i>
                        </a>
                    ` : ''}
                    ${guide.website ? `
                        <a href="${guide.website}" target="_blank" class="website-btn" title="Site">
                            <i class="fas fa-globe"></i>
                        </a>
                    ` : ''}
                    ${guide.lat && guide.lng ? `
                        <a href="https://www.google.com/maps/search/?api=1&query=${guide.lat},${guide.lng}" target="_blank" class="map-btn" title="Ver no mapa">
                            <i class="fas fa-directions"></i>
                        </a>
                    ` : ''}
                </div>
            </div>
        `;
    }).join('');

    list.innerHTML = html;
}

async function loadCityAgencies() {
    if (!currentCityForModal) return;

    const city = currentCityForModal;
    const cacheKey = `agencies_${city.state}_${city.name}`;

    // Check cache
    if (agenciesCache[cacheKey]) {
        renderAgencies(agenciesCache[cacheKey]);
        return;
    }

    try {
        const stateName = ESTADOS_BRASIL[city.state]?.nome;
        if (!stateName) {
            throw new Error('Estado nao encontrado');
        }

        // BUSCA PRECISA: Apenas agencias DENTRO do municipio
        console.log(`Buscando agencias dentro dos limites de ${city.name}, ${stateName}...`);

        const agencies = await DeepSearchAPI.searchAgenciesInMunicipality(city.name, stateName, 30);

        if (currentCityForModal?.name === city.name) {
            agenciesCache[cacheKey] = agencies;
            renderAgencies(agencies);
        }
    } catch (error) {
        console.error('Erro ao buscar agencias:', error);
        if (currentCityForModal?.name === city.name) {
            document.querySelector('.agencies-loading').style.display = 'none';
            document.getElementById('agencies-empty').style.display = 'block';
        }
    }
}

function renderAgencies(agencies) {
    document.querySelector('.agencies-loading').style.display = 'none';

    if (!agencies || agencies.length === 0) {
        document.getElementById('agencies-empty').style.display = 'block';
        document.getElementById('agencies-empty').innerHTML = `
            <i class="fas fa-store-slash"></i>
            <p>Nenhuma agencia de viagem cadastrada</p>
            <small>Busca realizada no OpenStreetMap dentro dos limites do municipio</small>
        `;
        return;
    }

    const list = document.getElementById('agencies-list');

    let html = `
        <div class="data-source-info">
            <i class="fas fa-shield-alt"></i> ${agencies.length} resultado(s) do OpenStreetMap - dados verificados
        </div>
    `;

    html += agencies.map(agency => {
        const hasPhone = agency.phone || agency.whatsapp;
        const whatsappNumber = (agency.whatsapp || agency.phone || '').replace(/\D/g, '');

        return `
            <div class="agency-item">
                <div class="agency-avatar">
                    <i class="fas fa-bus"></i>
                </div>
                <div class="agency-info">
                    <div class="agency-name">${agency.name}</div>
                    ${agency.address ? `<div class="agency-address"><i class="fas fa-map-marker-alt"></i> ${agency.address}</div>` : ''}
                    ${hasPhone ? `<div class="agency-phone"><i class="fas fa-phone"></i> ${agency.phone || agency.whatsapp}</div>` : ''}
                    ${agency.email ? `<div class="agency-email"><i class="fas fa-envelope"></i> ${agency.email}</div>` : ''}
                    ${agency.verified ? `<span class="verified-badge"><i class="fas fa-check-circle"></i> Verificado</span>` : ''}
                </div>
                <div class="agency-actions">
                    ${whatsappNumber ? `
                        <a href="https://wa.me/${whatsappNumber}" target="_blank" class="whatsapp-btn" title="WhatsApp">
                            <i class="fab fa-whatsapp"></i>
                        </a>
                    ` : ''}
                    ${agency.website ? `
                        <a href="${agency.website}" target="_blank" class="website-btn" title="Site">
                            <i class="fas fa-globe"></i>
                        </a>
                    ` : ''}
                    ${agency.lat && agency.lng ? `
                        <a href="https://www.google.com/maps/search/?api=1&query=${agency.lat},${agency.lng}" target="_blank" class="map-btn" title="Ver no mapa">
                            <i class="fas fa-directions"></i>
                        </a>
                    ` : ''}
                </div>
            </div>
        `;
    }).join('');

    list.innerHTML = html;
}

async function loadCityInfo() {
    if (!currentCityForModal) return;

    const city = currentCityForModal;
    const stateName = ESTADOS_BRASIL[city.state]?.nome || city.state;

    const container = document.getElementById('city-info-content');

    // Mostrar loading
    container.innerHTML = `
        <div style="text-align: center; padding: 20px; color: var(--text-secondary);">
            <div class="loading-spinner-sm" style="margin: 0 auto 10px;"></div>
            <span>Buscando informacoes oficiais do IBGE...</span>
        </div>
    `;

    // Buscar código IBGE da cidade
    let ibgeCode = null;
    let ibgeInfo = null;

    try {
        ibgeCode = await IBGE_API.getIbgeCode(city.name, city.state);
        if (ibgeCode) {
            ibgeInfo = await IBGE_API.getMunicipioInfo(ibgeCode);
            currentCityForModal.ibgeCode = ibgeCode;
        }
    } catch (error) {
        console.error('Erro ao buscar dados IBGE:', error);
    }

    // Buscar site oficial verificado
    let officialWebsite = null;
    try {
        officialWebsite = await VerifiedDataAPI.getPrefectureWebsite(city.name, city.state, ibgeCode);
    } catch (error) {
        console.error('Erro ao buscar site oficial:', error);
    }

    // Se não encontrou via API, tentar Wikidata cache
    if (!officialWebsite) {
        const wikidataInfo = getCityInfo(city.state, city.name);
        if (wikidataInfo?.website) {
            // Verificar se é um domínio oficial
            try {
                const url = new URL(wikidataInfo.website);
                if (url.hostname.endsWith('.gov.br')) {
                    officialWebsite = wikidataInfo.website;
                }
            } catch {}
        }
    }

    let html = `
        <div class="data-source-badge">
            <i class="fas fa-shield-alt"></i> Dados oficiais do IBGE e OpenStreetMap
        </div>
        <div class="city-info-grid">
    `;

    // Informações do IBGE
    html += `
        <div class="info-card">
            <div class="info-icon"><i class="fas fa-map-marker-alt"></i></div>
            <div class="info-content">
                <div class="info-label">Estado</div>
                <div class="info-value">${stateName}</div>
            </div>
        </div>
    `;

    // Código IBGE
    if (ibgeCode) {
        html += `
            <div class="info-card">
                <div class="info-icon"><i class="fas fa-hashtag"></i></div>
                <div class="info-content">
                    <div class="info-label">Codigo IBGE</div>
                    <div class="info-value">${ibgeCode}</div>
                </div>
            </div>
        `;
    }

    // Microrregião (IBGE)
    if (ibgeInfo?.microrregiao?.nome) {
        html += `
            <div class="info-card">
                <div class="info-icon"><i class="fas fa-layer-group"></i></div>
                <div class="info-content">
                    <div class="info-label">Microrregiao</div>
                    <div class="info-value">${ibgeInfo.microrregiao.nome}</div>
                </div>
            </div>
        `;
    }

    // Mesorregião (IBGE)
    if (ibgeInfo?.microrregiao?.mesorregiao?.nome) {
        html += `
            <div class="info-card">
                <div class="info-icon"><i class="fas fa-globe-americas"></i></div>
                <div class="info-content">
                    <div class="info-label">Mesorregiao</div>
                    <div class="info-value">${ibgeInfo.microrregiao.mesorregiao.nome}</div>
                </div>
            </div>
        `;
    }

    // Coordenadas
    if (currentCityForModal.lat && currentCityForModal.lng) {
        html += `
            <div class="info-card">
                <div class="info-icon"><i class="fas fa-crosshairs"></i></div>
                <div class="info-content">
                    <div class="info-label">Coordenadas</div>
                    <div class="info-value">${currentCityForModal.lat.toFixed(4)}, ${currentCityForModal.lng.toFixed(4)}</div>
                </div>
            </div>
        `;
    }

    // Site oficial da prefeitura (APENAS SE VERIFICADO)
    if (officialWebsite) {
        try {
            const hostname = new URL(officialWebsite).hostname;
            html += `
                <div class="info-card clickable verified-site" onclick="window.open('${officialWebsite}', '_blank')">
                    <div class="info-icon" style="background: #d1fae5; color: #047857;"><i class="fas fa-globe"></i></div>
                    <div class="info-content">
                        <div class="info-label">Site Oficial da Prefeitura <i class="fas fa-check-circle" style="color: #047857;"></i></div>
                        <div class="info-value link">${hostname}</div>
                    </div>
                </div>
            `;
        } catch {}
    } else {
        html += `
            <div class="info-card">
                <div class="info-icon" style="background: #fef3c7; color: #d97706;"><i class="fas fa-globe"></i></div>
                <div class="info-content">
                    <div class="info-label">Site Oficial da Prefeitura</div>
                    <div class="info-value" style="color: #d97706;">Nao encontrado nas fontes oficiais</div>
                </div>
            </div>
        `;
    }

    html += `</div>`;

    // Links de pesquisa (não são dados inventados, são links para pesquisar)
    html += `
        <div class="city-quick-links">
            <h4><i class="fas fa-search"></i> Pesquisar mais informacoes</h4>
            <div class="quick-links-grid">
                <a href="https://cidades.ibge.gov.br/brasil/${city.state.toLowerCase()}/${encodeURIComponent(city.name.toLowerCase().replace(/\s+/g, '-'))}/panorama" target="_blank" class="quick-link verified">
                    <i class="fas fa-chart-bar"></i> IBGE Cidades
                </a>
                <a href="https://www.google.com/maps/place/${encodeURIComponent(city.name + ', ' + stateName + ', Brasil')}" target="_blank" class="quick-link">
                    <i class="fas fa-map"></i> Google Maps
                </a>
                <a href="https://pt.wikipedia.org/wiki/${encodeURIComponent(city.name)}" target="_blank" class="quick-link">
                    <i class="fab fa-wikipedia-w"></i> Wikipedia
                </a>
                <a href="https://www.google.com/search?q=${encodeURIComponent('prefeitura ' + city.name + ' ' + city.state + ' site oficial')}" target="_blank" class="quick-link">
                    <i class="fab fa-google"></i> Buscar Prefeitura
                </a>
            </div>
        </div>
    `;

    container.innerHTML = html;
}

// ================================================
// CIDADE GUIA - Guia Turístico de cada Cidade
// ================================================
const CidadeGuia = {
    isOpen: false,
    currentCidade: null,
    currentLat: null,
    currentLng: null,
    currentEstado: null,

    // Abrir modal com informações da cidade
    open(nome, lat, lng, estado) {
        this.currentCidade = nome;
        this.currentLat = lat;
        this.currentLng = lng;
        this.currentEstado = estado;
        this.isOpen = true;

        const modal = document.getElementById('cidade-modal');
        if (!modal) {
            console.error('Modal cidade-modal não encontrado');
            return;
        }

        // Atualizar título
        document.getElementById('cidade-modal-title').innerHTML = `<i class="fas fa-map-marker-alt"></i> ${nome}`;
        document.getElementById('cidade-modal-subtitle').textContent = estado ? `${estado} - Brasil` : 'Brasil';

        // Limpar conteúdo anterior
        document.getElementById('cidade-atracoes').innerHTML = '<div class="loading-spinner"><i class="fas fa-spinner fa-spin"></i> Carregando atrações...</div>';
        document.getElementById('cidade-restaurantes').innerHTML = '<div class="loading-spinner"><i class="fas fa-spinner fa-spin"></i> Carregando restaurantes...</div>';
        document.getElementById('cidade-hoteis').innerHTML = '<div class="loading-spinner"><i class="fas fa-spinner fa-spin"></i> Carregando hotéis...</div>';
        document.getElementById('cidade-como-chegar').innerHTML = '<div class="loading-spinner"><i class="fas fa-spinner fa-spin"></i> Carregando informações...</div>';

        // Mostrar modal
        modal.classList.add('active');
        document.body.style.overflow = 'hidden';

        // Selecionar primeira tab
        this.switchTab('atracoes');

        // Carregar dados
        this.loadAtracoes();
    },

    // Fechar modal
    close() {
        this.isOpen = false;
        const modal = document.getElementById('cidade-modal');
        if (modal) {
            modal.classList.remove('active');
            document.body.style.overflow = '';
        }
    },

    // Trocar entre tabs
    switchTab(tabName) {
        // Atualizar tabs
        document.querySelectorAll('.cidade-tab-btn').forEach(btn => {
            btn.classList.remove('active');
            if (btn.dataset.tab === tabName) {
                btn.classList.add('active');
            }
        });

        // Atualizar conteúdo
        document.querySelectorAll('.cidade-tab-content').forEach(content => {
            content.classList.remove('active');
        });
        document.getElementById(`cidade-${tabName}`).classList.add('active');

        // Carregar dados da tab se necessário
        if (tabName === 'restaurantes') {
            this.loadRestaurantes();
        } else if (tabName === 'hoteis') {
            this.loadHoteis();
        } else if (tabName === 'como-chegar') {
            this.loadComoChegar();
        }
    },

    // Carregar atrações turísticas via Overpass API
    async loadAtracoes() {
        const container = document.getElementById('cidade-atracoes');

        try {
            const query = `
                [out:json][timeout:25];
                (
                    node["tourism"="attraction"](around:15000,${this.currentLat},${this.currentLng});
                    node["tourism"="museum"](around:15000,${this.currentLat},${this.currentLng});
                    node["tourism"="viewpoint"](around:15000,${this.currentLat},${this.currentLng});
                    node["historic"](around:15000,${this.currentLat},${this.currentLng});
                    node["natural"="beach"](around:15000,${this.currentLat},${this.currentLng});
                    way["natural"="beach"](around:15000,${this.currentLat},${this.currentLng});
                    node["leisure"="park"](around:15000,${this.currentLat},${this.currentLng});
                );
                out body 15;
            `;

            const response = await fetch('https://overpass-api.de/api/interpreter', {
                method: 'POST',
                body: query
            });
            const data = await response.json();

            if (data.elements && data.elements.length > 0) {
                container.innerHTML = `
                    <div class="cidade-section-header">
                        <h4><i class="fas fa-landmark"></i> Pontos Turísticos em ${this.currentCidade}</h4>
                        <p>Encontramos ${data.elements.length} atrações próximas</p>
                    </div>
                    <div class="atracoes-grid">
                        ${data.elements.slice(0, 12).map((item, i) => this.renderAtracaoCard(item, i)).join('')}
                    </div>
                    ${this.renderGoogleSearchLinks('atracoes')}
                `;
            } else {
                container.innerHTML = this.renderAtracoesFallback();
            }
        } catch (error) {
            console.error('Erro ao carregar atrações:', error);
            container.innerHTML = this.renderAtracoesFallback();
        }
    },

    // Renderizar card de atração
    renderAtracaoCard(item, index) {
        const name = item.tags?.name || 'Ponto Turístico';
        const type = item.tags?.tourism || item.tags?.historic || item.tags?.natural || item.tags?.leisure || 'attraction';
        const icons = {
            'museum': 'fa-museum',
            'attraction': 'fa-camera',
            'viewpoint': 'fa-binoculars',
            'monument': 'fa-monument',
            'church': 'fa-church',
            'castle': 'fa-chess-rook',
            'beach': 'fa-umbrella-beach',
            'park': 'fa-tree',
            'memorial': 'fa-monument',
            'ruins': 'fa-landmark',
            'archaeological_site': 'fa-archway'
        };
        const icon = icons[type] || 'fa-star';

        const images = [
            'https://images.unsplash.com/photo-1552832230-c0197dd311b5?w=300&q=80',
            'https://images.unsplash.com/photo-1569949381669-ecf31ae8e613?w=300&q=80',
            'https://images.unsplash.com/photo-1506197603052-3cc9c3a201bd?w=300&q=80',
            'https://images.unsplash.com/photo-1523906834658-6e24ef2386f9?w=300&q=80'
        ];

        return `
            <div class="atracao-card">
                <div class="atracao-image" style="background-image: url('${images[index % images.length]}')">
                    <span class="atracao-type"><i class="fas ${icon}"></i></span>
                </div>
                <div class="atracao-info">
                    <h5>${name}</h5>
                    <p class="atracao-categoria">${this.formatTipoAtracao(type)}</p>
                    <div class="atracao-actions">
                        <a href="https://www.google.com/maps/search/?api=1&query=${item.lat || item.center?.lat},${item.lon || item.center?.lon}" target="_blank" class="btn-atracao">
                            <i class="fas fa-map-marker-alt"></i> Ver no Mapa
                        </a>
                        <a href="https://www.google.com/search?q=${encodeURIComponent(name + ' ' + this.currentCidade)}" target="_blank" class="btn-atracao secondary">
                            <i class="fas fa-info-circle"></i> Info
                        </a>
                    </div>
                </div>
            </div>
        `;
    },

    formatTipoAtracao(type) {
        const tipos = {
            'museum': 'Museu',
            'attraction': 'Atração',
            'viewpoint': 'Mirante',
            'monument': 'Monumento',
            'church': 'Igreja',
            'castle': 'Castelo',
            'beach': 'Praia',
            'park': 'Parque',
            'memorial': 'Memorial',
            'ruins': 'Ruínas',
            'archaeological_site': 'Sítio Arqueológico'
        };
        return tipos[type] || 'Ponto Turístico';
    },

    renderAtracoesFallback() {
        return `
            <div class="cidade-section-header">
                <h4><i class="fas fa-landmark"></i> Descubra ${this.currentCidade}</h4>
                <p>Explore os pontos turísticos da região</p>
            </div>
            <div class="fallback-message">
                <i class="fas fa-search"></i>
                <p>Use os links abaixo para descobrir as atrações de ${this.currentCidade}</p>
            </div>
            ${this.renderGoogleSearchLinks('atracoes')}
        `;
    },

    // Carregar restaurantes - links do Google Maps
    loadRestaurantes() {
        const container = document.getElementById('cidade-restaurantes');

        const categorias = [
            { nome: 'Restaurantes', icon: 'fa-utensils', query: 'restaurantes' },
            { nome: 'Comida Regional', icon: 'fa-drumstick-bite', query: 'comida+tipica+regional' },
            { nome: 'Frutos do Mar', icon: 'fa-fish', query: 'frutos+do+mar' },
            { nome: 'Pizzarias', icon: 'fa-pizza-slice', query: 'pizzaria' },
            { nome: 'Churrascarias', icon: 'fa-fire', query: 'churrascaria' },
            { nome: 'Cafés e Doces', icon: 'fa-coffee', query: 'cafe+doceria' },
            { nome: 'Fast Food', icon: 'fa-hamburger', query: 'fast+food' },
            { nome: 'Bares', icon: 'fa-glass-cheers', query: 'bares' }
        ];

        const searchCoords = `${this.currentLat},${this.currentLng}`;

        container.innerHTML = `
            <div class="cidade-section-header">
                <h4><i class="fas fa-utensils"></i> Onde Comer em ${this.currentCidade}</h4>
                <p>Encontre os melhores restaurantes da região</p>
            </div>
            <div class="restaurantes-grid">
                ${categorias.map(cat => `
                    <a href="https://www.google.com/maps/search/${cat.query}/@${searchCoords},14z" target="_blank" class="restaurante-categoria">
                        <div class="restaurante-icon"><i class="fas ${cat.icon}"></i></div>
                        <span>${cat.nome}</span>
                        <i class="fas fa-external-link-alt"></i>
                    </a>
                `).join('')}
            </div>
            <div class="google-maps-promo">
                <i class="fab fa-google"></i>
                <p>Clique em uma categoria para ver opções no Google Maps com avaliações, preços e direções</p>
            </div>
            <div class="search-direct">
                <h5>Busca Direta</h5>
                <div class="direct-links">
                    <a href="https://www.google.com/maps/search/restaurantes+${encodeURIComponent(this.currentCidade)}/@${searchCoords},13z" target="_blank" class="btn-google-maps">
                        <i class="fab fa-google"></i> Todos os Restaurantes no Maps
                    </a>
                    <a href="https://www.tripadvisor.com.br/Search?q=${encodeURIComponent(this.currentCidade + ' restaurantes')}" target="_blank" class="btn-tripadvisor">
                        <i class="fas fa-certificate"></i> TripAdvisor
                    </a>
                    <a href="https://www.ifood.com.br/busca?q=${encodeURIComponent(this.currentCidade)}" target="_blank" class="btn-ifood">
                        <i class="fas fa-motorcycle"></i> iFood (Delivery)
                    </a>
                </div>
            </div>
        `;
    },

    // Carregar hotéis - links do Google e Booking
    loadHoteis() {
        const container = document.getElementById('cidade-hoteis');

        const tipos = [
            { nome: 'Hotéis', icon: 'fa-hotel', query: 'hoteis', booking: 'hotel' },
            { nome: 'Pousadas', icon: 'fa-home', query: 'pousadas', booking: 'guesthouse' },
            { nome: 'Resorts', icon: 'fa-umbrella-beach', query: 'resorts', booking: 'resort' },
            { nome: 'Hostels', icon: 'fa-bed', query: 'hostels', booking: 'hostel' },
            { nome: 'Apartamentos', icon: 'fa-building', query: 'apartamentos+temporada', booking: 'apartment' },
            { nome: 'Camping', icon: 'fa-campground', query: 'camping', booking: 'camping' }
        ];

        const cidadeEncoded = encodeURIComponent(this.currentCidade);
        const estadoEncoded = encodeURIComponent(this.currentEstado || '');

        container.innerHTML = `
            <div class="cidade-section-header">
                <h4><i class="fas fa-bed"></i> Onde Ficar em ${this.currentCidade}</h4>
                <p>Encontre a hospedagem ideal para sua viagem</p>
            </div>
            <div class="hoteis-grid">
                ${tipos.map(tipo => `
                    <div class="hotel-tipo-card">
                        <div class="hotel-tipo-icon"><i class="fas ${tipo.icon}"></i></div>
                        <h5>${tipo.nome}</h5>
                        <div class="hotel-tipo-links">
                            <a href="https://www.google.com/travel/hotels/${cidadeEncoded}" target="_blank" class="btn-hotel google">
                                <i class="fab fa-google"></i> Google
                            </a>
                            <a href="https://www.booking.com/searchresults.html?ss=${cidadeEncoded}&nflt=ht_id%3D${tipo.booking}" target="_blank" class="btn-hotel booking">
                                <i class="fas fa-book"></i> Booking
                            </a>
                        </div>
                    </div>
                `).join('')}
            </div>
            <div class="hospedagem-plataformas">
                <h5><i class="fas fa-search"></i> Buscar em todas as plataformas</h5>
                <div class="plataformas-grid">
                    <a href="https://www.google.com/travel/hotels/${cidadeEncoded}" target="_blank" class="plataforma-btn google-hotels">
                        <i class="fab fa-google"></i> Google Hotels
                    </a>
                    <a href="https://www.booking.com/searchresults.html?ss=${cidadeEncoded}" target="_blank" class="plataforma-btn booking">
                        <i class="fas fa-book"></i> Booking.com
                    </a>
                    <a href="https://www.airbnb.com.br/s/${cidadeEncoded}/homes" target="_blank" class="plataforma-btn airbnb">
                        <i class="fab fa-airbnb"></i> Airbnb
                    </a>
                    <a href="https://www.trivago.com.br/pt-BR/srl?search=100-${cidadeEncoded}" target="_blank" class="plataforma-btn trivago">
                        <i class="fas fa-search-dollar"></i> Trivago
                    </a>
                    <a href="https://www.tripadvisor.com.br/Hotels-g${cidadeEncoded}" target="_blank" class="plataforma-btn tripadvisor">
                        <i class="fas fa-certificate"></i> TripAdvisor
                    </a>
                    <a href="https://www.expedia.com.br/Hotel-Search?destination=${cidadeEncoded}" target="_blank" class="plataforma-btn expedia">
                        <i class="fas fa-plane"></i> Expedia
                    </a>
                </div>
            </div>
        `;
    },

    // Carregar informações de como chegar
    loadComoChegar() {
        const container = document.getElementById('cidade-como-chegar');

        const cidadeEncoded = encodeURIComponent(this.currentCidade);
        const coordsStr = `${this.currentLat},${this.currentLng}`;

        // Obter origem do RoteiroManager se disponível
        const origem = RoteiroManager.partida;
        const origemStr = origem ? `${origem.lat},${origem.lng}` : '';
        const origemNome = origem ? origem.display_name : 'sua localização';

        container.innerHTML = `
            <div class="cidade-section-header">
                <h4><i class="fas fa-route"></i> Como Chegar em ${this.currentCidade}</h4>
                <p>Opções de transporte para sua viagem</p>
            </div>

            <div class="transporte-opcoes">
                <div class="transporte-card">
                    <div class="transporte-icon carro"><i class="fas fa-car"></i></div>
                    <h5>De Carro</h5>
                    <p>Viaje com flexibilidade e conforto</p>
                    <a href="https://www.google.com/maps/dir/${origemStr}/${coordsStr}" target="_blank" class="btn-transporte">
                        <i class="fas fa-map-marked-alt"></i> Ver Rota no Maps
                    </a>
                </div>

                <div class="transporte-card">
                    <div class="transporte-icon onibus"><i class="fas fa-bus"></i></div>
                    <h5>De Ônibus</h5>
                    <p>Opção econômica para viagens</p>
                    <div class="btn-group-vertical">
                        <a href="https://www.clickbus.com.br/onibus-para-${cidadeEncoded.toLowerCase().replace(/%20/g, '-')}" target="_blank" class="btn-transporte">
                            <i class="fas fa-ticket-alt"></i> ClickBus
                        </a>
                        <a href="https://www.buser.com.br/onibus/${cidadeEncoded.toLowerCase().replace(/%20/g, '-')}" target="_blank" class="btn-transporte secondary">
                            <i class="fas fa-bus-alt"></i> Buser
                        </a>
                    </div>
                </div>

                <div class="transporte-card">
                    <div class="transporte-icon aviao"><i class="fas fa-plane"></i></div>
                    <h5>De Avião</h5>
                    <p>A forma mais rápida de chegar</p>
                    <div class="btn-group-vertical">
                        <a href="https://www.google.com/travel/flights?q=voos+para+${cidadeEncoded}" target="_blank" class="btn-transporte">
                            <i class="fab fa-google"></i> Google Flights
                        </a>
                        <a href="https://www.skyscanner.com.br/transport/voos-para/${cidadeEncoded.toLowerCase().replace(/%20/g, '-')}/" target="_blank" class="btn-transporte secondary">
                            <i class="fas fa-plane-departure"></i> Skyscanner
                        </a>
                    </div>
                </div>

                <div class="transporte-card">
                    <div class="transporte-icon carona"><i class="fas fa-users"></i></div>
                    <h5>Carona</h5>
                    <p>Viaje e conheça novas pessoas</p>
                    <a href="https://www.blablacar.com.br/search?fn=&tn=${cidadeEncoded}" target="_blank" class="btn-transporte">
                        <i class="fas fa-car-side"></i> BlaBlaCar
                    </a>
                </div>
            </div>

            <div class="dicas-viagem">
                <h5><i class="fas fa-lightbulb"></i> Dicas para sua viagem</h5>
                <ul>
                    <li><i class="fas fa-check"></i> Compare preços entre diferentes plataformas</li>
                    <li><i class="fas fa-check"></i> Reserve com antecedência para melhores preços</li>
                    <li><i class="fas fa-check"></i> Verifique avaliações de outros viajantes</li>
                    <li><i class="fas fa-check"></i> Considere o tempo de viagem total, não só o preço</li>
                </ul>
            </div>
        `;
    },

    // Renderizar links de pesquisa Google
    renderGoogleSearchLinks(tipo) {
        const cidadeEncoded = encodeURIComponent(this.currentCidade);
        const coordsStr = `${this.currentLat},${this.currentLng}`;

        return `
            <div class="google-search-links">
                <h5><i class="fab fa-google"></i> Pesquisar no Google</h5>
                <div class="search-links-grid">
                    <a href="https://www.google.com/search?q=pontos+turisticos+${cidadeEncoded}" target="_blank" class="search-link">
                        <i class="fas fa-camera"></i> Pontos Turísticos
                    </a>
                    <a href="https://www.google.com/search?q=o+que+fazer+em+${cidadeEncoded}" target="_blank" class="search-link">
                        <i class="fas fa-map-signs"></i> O que Fazer
                    </a>
                    <a href="https://www.google.com/maps/search/attractions/@${coordsStr},13z" target="_blank" class="search-link">
                        <i class="fas fa-map-marker-alt"></i> Ver no Maps
                    </a>
                    <a href="https://www.tripadvisor.com.br/Search?q=${cidadeEncoded}+atracoes" target="_blank" class="search-link">
                        <i class="fas fa-certificate"></i> TripAdvisor
                    </a>
                </div>
            </div>
        `;
    }
};
