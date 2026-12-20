/* =========================================================
   Общие данные для интерактивной карты поездки
   (несколько городов в одном файле-приложении).

   Города лежат в папке data/ (data/hong-kong.js, data/tokyo.js …).
   Каждый файл города вызывает window.TRAVEL_DATA.addCity({...}):

     window.TRAVEL_DATA.addCity({
       id: 'tokyo',                 // латиницей, используется в адресе #tokyo
       name: 'Токио',               // по-русски
       en: 'Tokyo',                 // для ссылок на отзывы
       code: 'TY',                  // 1–2 буквы для значка (необязательно)
       center: [35.68, 139.76],     // центр карты
       bounds: [[35.5, 139.5], [35.9, 139.95]], // границы для кнопки «Сбросить вид»
       zoom: 12,                    // стартовый зум (необязательно)
       minZoom: 10,                 // минимальный зум (необязательно)
       categories: { ... },         // доп. категории города (необязательно)
       places: [ { ... }, { ... } ]  // места в том же формате, что у Гонконга
     });

   Новый файл города нужно подключить в index.html (скрипт после data.js)
   и в build-single.ps1 он подхватится автоматически.
   ========================================================= */

window.TRAVEL_DATA = {
  categories: {
    modern:   { label: 'Современные',        color: '#2563eb' },
    historic: { label: 'Исторические',       color: '#8a5a2b' },
    culture:  { label: 'Культура и события', color: '#dc2626' },
    nature:   { label: 'Природные',          color: '#15803d' },
    food:     { label: 'Еда',                color: '#b45309' },
    street:   { label: 'Улицы и рынки',      color: '#7c3aed' }
  },

  priorities: {
    1: { label: 'Обязательно',     hint: 'Must-see, планируйте в первую очередь' },
    2: { label: 'Очень важно',     hint: 'Топ-места, постарайтесь включить' },
    3: { label: 'Важно',           hint: 'Стоит увидеть, если рядом' },
    4: { label: 'Если есть время', hint: 'Хороший вариант на свободный день' },
    5: { label: 'Дополнительно',   hint: 'Бонус для искушённых путешественников' }
  },

  cities: [],

  // Добавляет город. Категории города дополняют общие (можно переопределить
  // название или цвет существующей категории).
  addCity: function (city) {
    var merged = {};
    var key;
    for (key in this.categories) {
      if (Object.prototype.hasOwnProperty.call(this.categories, key)) {
        merged[key] = this.categories[key];
      }
    }
    if (city.categories) {
      for (key in city.categories) {
        if (Object.prototype.hasOwnProperty.call(city.categories, key)) {
          merged[key] = city.categories[key];
        }
      }
    }

    city.categories = merged;
    city.places = city.places || [];
    city.id = city.id || ('city-' + (this.cities.length + 1));
    city.name = city.name || city.id;
    city.en = city.en || city.name;
    city.code = city.code || String(city.name).replace(/[^A-Za-zА-Яа-яЁё]/g, '').slice(0, 2).toUpperCase() || 'MAP';
    city.zoom = city.zoom || 12;
    city.minZoom = city.minZoom || 10;
    city.maxZoom = city.maxZoom || 18;
    if (!city.center && city.bounds) {
      city.center = [
        (city.bounds[0][0] + city.bounds[1][0]) / 2,
        (city.bounds[0][1] + city.bounds[1][1]) / 2
      ];
    }
    if (!city.bounds && city.center) {
      city.bounds = [
        [city.center[0] - 0.15, city.center[1] - 0.2],
        [city.center[0] + 0.15, city.center[1] + 0.2]
      ];
    }

    this.cities.push(city);
    return city;
  }
};
