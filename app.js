
const API_KEY = "bda3b3d1e011c1342bb3d7c3522d12c489364155f3b804952260a91a810abad8";

const BASE_URL =
    "https://apis.data.go.kr/B551011/KorService2";

const PET_BATCH = 1000;
const CANDIDATE_BATCH = 500;
const DISPLAY_SIZE = 12;

const $ = id => document.getElementById(id);

const CATEGORY_NAMES = {
    12: "관광지",
    14: "문화시설",
    15: "축제·행사",
    25: "여행코스",
    28: "레포츠",
    32: "숙박시설",
    38: "쇼핑",
    39: "음식점"
};

let petIndex = null;
let activeSearch = null;
let places = [];
let savedOnly = false;
let loading = false;
let failed = false;


// ========================================
// 1. 브라우저 저장 기능
// ========================================

function readStorage(key, fallback) {
    try {
        return JSON.parse(localStorage.getItem(key)) ?? fallback;
    } catch {
        return fallback;
    }
}

function saveStorage(key, value) {
    try {
        localStorage.setItem(key, JSON.stringify(value));
        return true;
    } catch {
        return false;
    }
}

let favorites = readStorage("kt_favorites", []);
let checked = readStorage("kt_checklist", {});

let profile = readStorage("kt_profile", {
    name: "",
    weight: 7,
    size: "",
    carrier: false
});

$("dogName").value = profile.name || "";
$("weight").value = profile.weight || 7;
$("size").value = profile.size || "";
$("carrier").checked = Boolean(profile.carrier);


// ========================================
// 2. TourAPI 공통 호출 함수
// ========================================

async function getData(endpoint, options = {}) {

    if (
        API_KEY === "YOUR_API_KEY" ||
        !API_KEY.trim()
    ) {
        throw new Error(
            "app.js 첫 줄에 API 인증키를 설정해주세요."
        );
    }

    const params = new URLSearchParams({
        serviceKey: API_KEY.trim(),
        MobileOS: "WEB",
        MobileApp: "Kkorittara",
        _type: "json",
        ...options
    });

    const controller = new AbortController();

    const timer = setTimeout(
        () => controller.abort(),
        25000
    );

    try {
        const response = await fetch(
            `${BASE_URL}/${endpoint}?${params}`,
            { signal: controller.signal }
        );

        if (!response.ok) {
            throw new Error("HTTP " + response.status);
        }

        const data = await response.json();

        const result = data.response;

        if (
            !result ||
            String(result.header.resultCode) !== "0000"
        ) {
            throw new Error(
                result?.header?.resultMsg ||
                "API 응답을 확인해주세요."
            );
        }

        const item = result.body.items?.item;

        return {
            items: Array.isArray(item)
                ? item
                : item
                    ? [item]
                    : [],

            total: Number(
                result.body.totalCount ?? 0
            )
        };

    } finally {
        clearTimeout(timer);
    }
}


// ========================================
// 3. 반려동물 동반정보 연결 준비
// ========================================

function contentId(item) {
    return String(
        item.contentid || item.contentId || ""
    );
}

async function loadPetIndex() {

    if (petIndex) return petIndex;

    $("message").textContent =
        "반려동물 동반정보를 연결하는 중이에요...";

    const first = await getData("detailPetTour2", {
        numOfRows: PET_BATCH,
        pageNo: 1
    });

    const index = new Map();

    function addItems(items) {

        items.forEach(pet => {

            const id = contentId(pet);

            if (id) {
                index.set(id, pet);
            }
        });
    }

    addItems(first.items);

    if (!first.items.length && first.total > 0) {
        throw new Error(
            "반려동물 정보를 불러오지 못했습니다."
        );
    }

    const batchSize =
        first.items.length || PET_BATCH;

    const totalPages =
        Math.ceil(first.total / batchSize);

    if (totalPages > 150) {
        throw new Error(
            "API 페이지 조회 제한을 확인해주세요."
        );
    }

    for (
        let start = 2;
        start <= totalPages;
        start += 3
    ) {

        const requests = [];

        for (
            let p = start;
            p < start + 3 && p <= totalPages;
            p++
        ) {
            requests.push(
                getData("detailPetTour2", {
                    numOfRows: batchSize,
                    pageNo: p
                })
            );
        }

        const results = await Promise.all(requests);

        results.forEach(result => {
            addItems(result.items);
        });

        $("message").textContent =
            `반려동물 동반정보 ${index.size.toLocaleString()}건 연결 중...`;
    }

    petIndex = index;

    return petIndex;
}


// ========================================
// 4. 반려견 맞춤 조건 분석
// ========================================

function cleanText(value) {

    return String(value || "")
        .replace(/<br\s*\/?>/gi, " ")
        .replace(/<[^>]*>/g, " ")
        .trim();
}

function analyzePet(pet) {

    const weight = Number(profile.weight);
    const size = profile.size;
    const carrier = profile.carrier;

    const allowed =
        cleanText(pet.acmpyPsblCpam);

    const text = [
        allowed,
        pet.acmpyNeedMtr,
        pet.acmpyTypeCd,
        pet.etcAcmpyInfo,
        pet.relaAcdntRiskMtr
    ].map(cleanText).join(" ");

    const limits = [
        ...allowed.matchAll(
            /(\d+(?:\.\d+)?)\s*kg\s*(이하|미만)/gi
        )
    ];

    if (limits.length > 1) {
        return {
            kind: "unknown",
            label: "복합 체중 조건 확인"
        };
    }

    if (
        limits.length === 1 &&
        !/권장|예외|협의/.test(allowed)
    ) {

        const limit = limits[0];
        const max = Number(limit[1]);

        const over =
            (limit[2] === "이하" && weight > max) ||
            (limit[2] === "미만" && weight >= max);

        if (over) {
            return {
                kind: "restricted",
                label: "표기된 체중 제한 확인"
            };
        }
    }

    const sizeLimit =
        allowed.match(/(소형견|중형견|대형견)\s*만/);

    if (
        sizeLimit &&
        size &&
        size !== sizeLimit[1]
    ) {
        return {
            kind: "restricted",
            label: "크기 제한 확인"
        };
    }

    if (
        /이동장|이동가방|켄넬/.test(text) &&
        !carrier
    ) {
        return {
            kind: "conditional",
            label: "이동장 조건 확인"
        };
    }

    if (
        /동반\s*불가|출입\s*금지|제외|제한/.test(allowed)
    ) {
        return {
            kind: "restricted",
            label: "제한 조건 확인"
        };
    }

    if (
        /목줄|입마개|예약|이동장|켄넬|유모차|일부\s*구역|배변/.test(text) ||
        limits.length ||
        sizeLimit
    ) {
        return {
            kind: "conditional",
            label: "조건부 가능 · 원문 확인"
        };
    }

    if (/전\s*견종/.test(allowed)) {
        return {
            kind: "possible",
            label: "동반 가능 정보 있음"
        };
    }

    return {
        kind: "unknown",
        label: "세부 조건 확인 필요"
    };
}


// ========================================
// 5. 맞춤 프로필 저장
// ========================================

$("profileForm").addEventListener("submit", event => {

    event.preventDefault();

    profile = {
        name: $("dogName").value.trim(),
        weight: Number($("weight").value),
        size: $("size").value,
        carrier: $("carrier").checked
    };

    const success =
        saveStorage("kt_profile", profile);

    $("profileMessage").textContent =
        success
            ? "저장 완료!"
            : "현재 세션에만 적용됩니다.";

    if (savedOnly) {
        render();
    } else {
        startSearch();
    }
});


// ========================================
// 6. 검색 초기화
// ========================================

function setBusy(value) {

    loading = value;

    $("searchButton").disabled = value;
    $("saveProfile").disabled = value;
    $("retry").disabled = value;
}

function startSearch() {

    if (loading) return;

    savedOnly = false;
    failed = false;
    places = [];

    activeSearch = {
        keyword: $("keyword").value.trim(),
        region: $("region").value,
        category: $("category").value,
        condition: $("condition").value,

        page: 1,
        scanned: 0,
        total: 0,
        rows: CANDIDATE_BATCH,

        buffer: [],
        seen: new Set(),

        done: false
    };

    $("retry").hidden = true;
    $("searchForm").hidden = false;

    $("sectionTitle").textContent =
        profile.name
            ? `${profile.name}와 함께 가볼 만한 곳`
            : "어디로 떠날까?";

    updateNavigation();
    render();

    loadNext();
}


// ========================================
// 7. 전국 키워드 / 지역 검색
// ========================================

async function loadNext() {

    if (
        loading ||
        failed ||
        savedOnly ||
        !activeSearch
    ) {
        return;
    }

    const search = activeSearch;

    if (search.done && !search.buffer.length) {
        return;
    }

    setBusy(true);

    try {

        const index = await loadPetIndex();

        let scannedPages = 0;

        while (
            search.buffer.length < DISPLAY_SIZE &&
            !search.done &&
            scannedPages < 2
        ) {

            $("message").textContent =
                "조건에 맞는 여행지를 찾고 있어요...";

            const params = {
                numOfRows: search.rows,
                pageNo: search.page,
                arrange: "C"
            };

            if (search.region) {
                params.lDongRegnCd = search.region;
            }

            let endpoint;

            if (search.keyword) {

                endpoint = "searchKeyword2";
                params.keyword = search.keyword;

            } else {

                endpoint = "areaBasedList2";

                if (search.category) {
                    params.contentTypeId =
                        search.category;
                }
            }

            const result =
                await getData(endpoint, params);

            search.total = result.total;

            if (
                search.page === 1 &&
                result.items.length > 0 &&
                result.items.length < search.rows &&
                result.total > result.items.length
            ) {
                search.rows = result.items.length;
            }

            search.scanned += result.items.length;

            for (const info of result.items) {

                const id = contentId(info);
                const pet = index.get(id);

                // 반려동물 동반정보가 있는 장소만 표시
                if (!id || !pet) continue;

                // 유형별 필터
                if (
                    search.category &&
                    String(info.contenttypeid) !==
                    search.category
                ) {
                    continue;
                }

                // 반려견 맞춤 동반 조건
                const status = analyzePet(pet);

                if (
                    search.condition &&
                    status.kind !== search.condition
                ) {
                    continue;
                }

                // 중복 관광지 제외
                if (search.seen.has(id)) continue;

                search.seen.add(id);

                search.buffer.push({
                    id,
                    info,
                    pet
                });
            }

            search.page++;
            scannedPages++;

            if (
                result.items.length === 0 ||
                (
                    search.total > 0 &&
                    search.scanned >= search.total
                ) ||
                (
                    search.total === 0 &&
                    result.items.length < search.rows
                )
            ) {
                search.done = true;
            }
        }

        places.push(
            ...search.buffer.splice(0, DISPLAY_SIZE)
        );

        if (
            search.done &&
            !search.buffer.length
        ) {
            $("message").textContent =
                "조건에 맞는 여행지를 모두 표시했어요.";
        } else {
            $("message").textContent =
                "아래로 스크롤하면 여행지를 자동으로 불러와요.";
        }

        if (
            !places.length &&
            !search.done
        ) {
            $("message").textContent =
                "맞는 여행지를 계속 찾고 있어요...";
        }

    } catch (error) {

        failed = true;

        $("message").textContent =
            "조회 오류: " + error.message;

        $("retry").hidden = false;

    } finally {

        setBusy(false);
        render();
        scheduleNext();
    }
}


// ========================================
// 8. 무한 스크롤
// ========================================

function scheduleNext() {

    if (
        loading ||
        failed ||
        savedOnly ||
        !activeSearch
    ) {
        return;
    }

    if (
        activeSearch.done &&
        !activeSearch.buffer.length
    ) {
        return;
    }

    const rect =
        $("sentinel").getBoundingClientRect();

    if (rect.top < window.innerHeight + 250) {

        setTimeout(() => {
            loadNext();
        }, 180);
    }
}

const observer = new IntersectionObserver(
    entries => {

        if (entries.some(entry => entry.isIntersecting)) {
            loadNext();
        }
    },
    {
        rootMargin: "250px"
    }
);

observer.observe($("sentinel"));

$("searchForm").addEventListener("submit", event => {

    event.preventDefault();
    startSearch();
});

$("retry").addEventListener("click", () => {

    failed = false;
    $("retry").hidden = true;

    loadNext();
});


// ========================================
// 9. 관광지 카드 생성
// ========================================

function element(tag, text, className) {

    const node = document.createElement(tag);

    if (text) node.textContent = text;

    if (className) {
        node.className = className;
    }

    return node;
}

function createCard(place) {

    const { info, pet } = place;

    const card = element(
        "article", "", "card"
    );

    const photo = element(
        "div", "", "card-photo"
    );

    if (
        info.firstimage &&
        /^https?:\/\//i.test(info.firstimage)
    ) {

        const img = document.createElement("img");

        img.src = info.firstimage;
        img.alt = info.title || "관광지 사진";
        img.loading = "lazy";

        img.onerror = () => {
            photo.textContent = "🐾";
        };

        photo.append(img);

    } else {

        photo.textContent = "🐾";
    }

    const body = element(
        "div", "", "card-body"
    );

    const category = element(
        "span",
        CATEGORY_NAMES[info.contenttypeid] || "여행지",
        "category-tag"
    );

    const title = element(
        "h3",
        info.title || "관광지 이름 확인 필요"
    );

    const address = element(
        "p",
        cleanText(info.addr1) || "주소 정보 없음",
        "address"
    );

    const status = analyzePet(pet);

    const badge = element(
        "span",
        status.label,
        "status " + status.kind
    );

    const allowed = element(
        "p",
        cleanText(pet.acmpyPsblCpam) ||
        "동반 조건 정보 없음"
    );

    const details = document.createElement("details");

    details.append(
        element("summary", "세부 동반 조건 확인")
    );

    const fields = [
        ["출입 범위", pet.acmpyTypeCd],
        ["동반 가능 동물", pet.acmpyPsblCpam],
        ["필수사항", pet.acmpyNeedMtr],
        ["주의사항", pet.relaAcdntRiskMtr],
        ["관련 시설", pet.relaPosesFclty],
        ["기타 안내", pet.etcAcmpyInfo]
    ];

    fields.forEach(([label, value]) => {

        details.append(
            element(
                "p",
                label + ": " +
                (cleanText(value) || "정보 없음")
            )
        );
    });

    const actions = element(
        "div", "", "card-actions"
    );

    const saved = favorites.some(
        item => String(item.id) === String(place.id)
    );

    const favoriteButton = element(
        "button",
        saved ? "♥ 찜 해제" : "♡ 찜하기",
        saved ? "saved" : ""
    );

    favoriteButton.addEventListener("click", () => {
        toggleFavorite(place);
    });

    actions.append(favoriteButton);

    body.append(
        category,
        title,
        address,
        badge,
        allowed,
        details,
        actions
    );

    card.append(photo, body);

    return card;
}


// ========================================
// 10. 찜한 여행지 관리
// ========================================

function toggleFavorite(place) {

    const exists = favorites.some(
        item => String(item.id) === String(place.id)
    );

    if (exists) {

        favorites = favorites.filter(
            item => String(item.id) !== String(place.id)
        );

    } else {

        favorites.push(place);
    }

    saveStorage("kt_favorites", favorites);

    render();
    renderChecklist();
}

function updateNavigation() {

    $("explore").classList.toggle(
        "nav-active", !savedOnly
    );

    $("favorites").classList.toggle(
        "nav-active", savedOnly
    );
}

$("favorites").addEventListener("click", () => {

    savedOnly = true;

    $("sectionTitle").textContent = "찜한 장소";
    $("searchForm").hidden = true;
    $("retry").hidden = true;

    updateNavigation();
    render();
});

$("explore").addEventListener("click", () => {

    savedOnly = false;

    $("sectionTitle").textContent =
        profile.name
            ? `${profile.name}와 함께 가볼 만한 곳`
            : "어디로 떠날까?";

    $("searchForm").hidden = false;
    $("retry").hidden = !failed;

    updateNavigation();
    render();
    scheduleNext();
});


// ========================================
// 11. 화면 출력
// ========================================

function render() {

    const source =
        savedOnly ? favorites : places;

    $("result").replaceChildren();

    source.forEach(place => {

        $("result").append(
            createCard(place)
        );
    });

    $("count").textContent = savedOnly
        ? `찜한 여행지 ${favorites.length}개`
        : `조건에 맞는 여행지 ${places.length}개 표시 중`;

    if (!source.length) {

        let message;

        if (savedOnly) {

            message = "아직 찜한 여행지가 없어요.";

        } else if (failed) {

            message = "데이터를 불러오지 못했습니다.";

        } else if (activeSearch?.done) {

            message = "조건에 맞는 여행지가 없어요.";

        } else {

            message = "함께 갈 여행지를 찾고 있어요.";
        }

        $("result").append(
            element("div", message, "empty")
        );
    }

    $("sentinel").hidden = savedOnly;

    if (savedOnly) {
        $("message").textContent =
            "찜한 여행지의 저장 당시 정보입니다.";
    }
}


// ========================================
// 12. 여행 준비물 체크리스트
// ========================================

function renderChecklist() {

    const supplies = new Set([
        "목줄",
        "배변 봉투",
        "물"
    ]);

    favorites.forEach(place => {

        const pet = place.pet;

        const text = [
            pet.acmpyPsblCpam,
            pet.acmpyNeedMtr,
            pet.etcAcmpyInfo,
            pet.relaAcdntRiskMtr
        ].map(cleanText).join(" ");

        if (/입마개/.test(text)) {
            supplies.add("입마개 조건 확인");
        }

        if (/이동장|켄넬|이동가방/.test(text)) {
            supplies.add("이동장 조건 확인");
        }

        if (/유모차/.test(text)) {
            supplies.add("유모차 조건 확인");
        }

        if (/예약/.test(text)) {
            supplies.add("사전 예약 조건 확인");
        }

        if (/접종/.test(text)) {
            supplies.add("접종 증빙 조건 확인");
        }
    });

    $("preparation").replaceChildren();

    function updateProgress() {

        const done = [...supplies].filter(
            name => checked[name]
        ).length;

        const percent =
            Math.round(done / supplies.size * 100);

        $("progressText").textContent =
            `${done} / ${supplies.size}개 준비 완료 (${percent}%)`;

        $("progressBar").style.width =
            percent + "%";
    }

    supplies.forEach(name => {

        const label =
            document.createElement("label");

        const input =
            document.createElement("input");

        input.type = "checkbox";
        input.checked = Boolean(checked[name]);

        input.addEventListener("change", () => {

            checked[name] = input.checked;

            saveStorage("kt_checklist", checked);

            updateProgress();
        });

        label.append(input, " " + name);

        $("preparation").append(label);
    });

    updateProgress();
}


// ========================================
// 13. 최초 실행
// ========================================

renderChecklist();
startSearch();


// 로고 클릭 시 메인 화면으로 이동

$("homeLogo").addEventListener("click", event => {

    event.preventDefault();

    $("explore").click();

    window.scrollTo({
        top: 0,
        behavior: "smooth"
    });
});

// 상단 메뉴 클릭 시 여행지 목록으로 이동

["explore", "favorites"].forEach(id => {

    $(id).addEventListener("click", () => {

        $("exploreSection").scrollIntoView({
            behavior: "smooth",
            block: "start"
        });
    });
});