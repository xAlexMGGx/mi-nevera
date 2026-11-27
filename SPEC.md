# SPEC — Nevera digital

> Documento de especificación para implementar la app por fases con Claude Code.
> Es la fuente de verdad: si algo del código contradice este documento, manda este documento.
> Si algo no está definido aquí, **pregunta antes de decidir**.

---

## 1. Visión

App para saber en todo momento qué comida hay en cada casa (frigorífico, congelador y despensa), en qué cantidad y cuándo caduca, para no tirar comida y no comprar de más. La usará una familia (unas pocas personas) que comparte una o varias casas y la edita en tiempo real.

**Usuarios:** familia y personas cercanas. Una cuenta por persona. No se publica en App Store ni Google Play.

**Dispositivos:** iPhone primero, Android después. Ambos con la misma app (PWA instalable).

---

## 2. Principios de diseño (obligatorios)

1. **El producto importa, la marca no.** La marca nunca aparece en la vista principal del inventario; solo en el detalle del producto y en la lista de la compra.
2. **Nada se rellena solo.** Las fechas sugeridas (por historial o por la guía de conservación) se muestran como *chips* que el usuario acepta con un toque. Si no los toca, el campo queda vacío.
3. **Siempre preview antes de cambios masivos.** Escanear ticket y "He cocinado esto" muestran una vista previa editable antes de aplicar nada.
4. **Operaciones atómicas en servidor.** Restar, mover, abrir, etc. se hacen con funciones de Postgres (RPC) que operan sobre el valor actual ("resta 1"), nunca enviando el valor final desde el cliente. Así dos personas pueden editar a la vez sin pisarse.
5. **Sin usuarios en el historial.** El historial de movimientos no guarda quién hizo cada acción (decisión deliberada para evitar mal ambiente). No añadir `user_id` a esa tabla.
6. **Bilingüe desde el primer día.** Español e inglés; ningún texto de interfaz escrito a mano en los componentes, todo con claves de traducción.
7. **No inventar datos de seguridad alimentaria.** Los tiempos de conservación y la información de seguridad salen de fuentes oficiales citadas (ver §9) y el propietario los revisa antes de darlos por buenos.
8. **Mobile-first.** Diseñada para usarse con una mano en el móvil. Respetar las zonas seguras del iPhone (notch, barra inferior). Soporte de modo oscuro.

---

## 3. Stack y arquitectura

| Pieza | Elección |
|---|---|
| Frontend | React + Vite + TypeScript |
| Estilos | Tailwind CSS |
| PWA | `vite-plugin-pwa` (manifest, service worker, instalable en iOS y Android) |
| Datos en cliente | TanStack Query; caché persistida en IndexedDB para consulta sin conexión |
| i18n | `i18next` + `react-i18next` |
| Backend | Supabase: Auth, Postgres con Row Level Security, Realtime, Storage, Edge Functions, `pg_cron` |
| Búsqueda | `Fuse.js` (difusa, en cliente). Fase 8: embeddings con `pgvector` |
| Código de barras | `@zxing/browser` (Safari en iPhone no ofrece un lector nativo fiable) |
| Datos de producto | API de Open Food Facts (por código de barras). Verificar la documentación actual antes de implementar |
| IA | Modelo multimodal de Anthropic (Claude) vía API, **solo** desde Edge Functions. Nombre del modelo en variable de entorno, no en el código |
| Push | Web Push con claves VAPID (en iOS solo funciona con la app instalada en pantalla de inicio) |
| Hosting | GitHub Pages. Usar `HashRouter` (o equivalente) para evitar 404 al recargar rutas |

**Secretos:**
- En el cliente solo va la URL de Supabase y la *publishable key* (`sb_publishable_…`; es pública, la seguridad la da RLS). Sustituye a la antigua *anon key*, que Supabase retira a finales de 2026.
- La *secret key* (`sb_secret_…`, sustituye a la *service role key*), la API key de Anthropic y la clave privada VAPID van **solo** en los secretos de Supabase Edge Functions. Nunca en el repo.
- Incluir `.env.example` sin valores reales.

**Sin conexión:** la app debe poder **consultar** el inventario de la última sincronización sin conexión (con un aviso visible "Sin conexión — solo lectura"). Editar sin conexión queda fuera de alcance.

---

## 4. Glosario

- **Casa:** unidad compartida (p. ej. "Casa", "Casa de la playa"). Tiene miembros, zonas, inventario, avisos, lista de la compra y recetas.
- **Zona:** Frigo, Congelador o Despensa. Cada casa tiene exactamente estas tres, creadas automáticamente.
- **Producto:** el concepto genérico ("Leche"). Pertenece a una casa.
- **Lote:** existencias de un producto con una misma fecha, marca y zona ("6 bricks de leche que caducan el 1/11, en el Frigo").
- **Unidad abierta:** unidad de un lote que se ha empezado ("brick abierto, queda 60 %").
- **Táper / resto:** producto de tipo *plato cocinado* (nombre libre, fecha de cocinado, raciones).
- **Fecha impresa:** la que trae el envase. Tiene tipo: *caducidad* o *consumo preferente*.
- **Fecha de aviso:** fecha opcional que el usuario fija (normalmente con un chip) al abrir, congelar, descongelar o cocinar.
- **FEFO:** *first expired, first out*. Al consumir, se resta primero de lo que caduca antes.

---

## 5. Modelo de datos

Nombres orientativos; Claude Code puede ajustarlos manteniendo el significado. Todas las tablas con `id uuid`, `created_at`, `updated_at` salvo que se indique.

### 5.1 Usuarios y casas

- **`profiles`**: `id` (= `auth.users.id`), `display_name`, `locale` (`es`|`en`), `timezone` (por defecto `Europe/Madrid`), `notify_enabled` (bool, def. true), `notify_hour` (def. 9), `notify_days_ahead` (def. 2), `recipe_preferences` (texto libre), `active_house_id`, `tutorial_seen_at` (fase 9: cuándo vio o saltó el tutorial; vacío, aún no).
- **`houses`**: `name`, `created_by`.
- **`house_members`**: `house_id`, `user_id`, `role` (`owner`|`editor`), `joined_at`. PK compuesta.
- **`house_invites`**: `house_id`, `code` (corto, legible: 8 caracteres sin los que se confunden, como `ABCD-EFGH`), `created_by`, `expires_at` (def. 7 días), `used_at`. Cada código sirve una vez. También se comparte como enlace (`#/join/CÓDIGO`).
- **`zones`**: `house_id`, `kind` (`fridge`|`freezer`|`pantry`), `sort_order`. Se crean las tres al crear la casa (trigger).
- **`house_changes`**: `house_id`, `version`. Señal de tiempo real: sube con cada cambio de la casa y, al recibirla, cada móvil vuelve a leer sus datos (fase 2).

### 5.2 Catálogo base (global, solo lectura)

- **`catalog_items`**: `slug`, `name_es`, `name_en`, `icon` (emoji), `category`, `default_zone` (`fridge`|`freezer`|`pantry`), `default_quantity_kind`, `default_unit_label`, `default_content_amount`, `default_content_unit`, `synonyms_es[]`, `synonyms_en[]`.
- Semilla con **150–200 alimentos comunes** en España, generada como JSON en el repo (`supabase/seed/catalog.json`) y cargada con un script.
- **Categorías:** Lácteos y huevos · Carne · Pescado y marisco · Fruta · Verdura y hortalizas · Pan y bollería · Pasta, arroz y legumbres · Conservas · Congelados · Bebidas · Salsas, aceites y condimentos · Snacks y dulces · Desayuno · Platos cocinados · Otros.

### 5.3 Inventario

- **`products`**:
  - `house_id`, `catalog_item_id` (nullable), `name`, `category`, `icon` (nullable; si no, el del catálogo o uno genérico por categoría).
  - `kind`: `food` | `cooked_dish` (táper).
  - `quantity_kind`:
    - `count` — contable simple (huevos, latas, yogures).
    - `divisible` — contable con contenido divisible (bricks de 1 L, paquetes de 500 g, botes).
    - `bulk` — a granel / por peso (tomates 1,2 kg, queso 250 g).
  - `unit_label` (p. ej. "brick", "lata", "paquete"; para tápers "ración").
  - `content_amount` + `content_unit` (`g`|`kg`|`ml`|`l`|`ud`) — solo `divisible`.
  - `bulk_unit` (`g`|`kg`|`ml`|`l`) — solo `bulk`.
  - `preferred_brand` (nullable), `brand_notes` (texto libre, p. ej. "la de Auchan no me gustó").
  - `image_url` (nullable). URL `https` (Open Food Facts) o foto propia `photo:<ruta en Storage>` (fase 5); igual en `lots.image_url`.
  - `embedding vector` (fase 8).
- **`lots`**:
  - `house_id`, `zone_id`, `product_id`.
  - `quantity numeric` — significado según `quantity_kind`: `count` → unidades; `divisible` → unidades **cerradas**; `bulk` → cantidad en `bulk_unit`; `cooked_dish` → raciones.
  - `brand`, `barcode`, `image_url` (todos nullable).
  - `printed_date` (date, nullable) + `printed_date_type` (`expiry`|`best_before`, nullable).
  - `purchased_at` (date, def. hoy).
  - `cooked_at` (date, tápers).
  - `frozen_at`, `thawed_at` (date, nullable).
  - `reminder_date` (date, nullable) — fecha de aviso del lote (congelado, descongelado, táper o `bulk` abierto).
  - `container_number` (int, nullable) — solo tápers. Número para escribir en la tapa e identificar el recipiente físico. Único entre los tápers activos de la casa; al crear un táper se asigna **el número libre más bajo** (los números se reutilizan al vaciarse), editable.
  - `opened_at` (date, nullable) — solo para `bulk`/`count` cuando se quiera marcar como abierto.
  - `source` (`manual`|`ticket`|`barcode`|`recipe`|`move`).
  - Un lote con `quantity = 0` y sin unidades abiertas se elimina (o se archiva, ver `date_samples`).
- **`opened_units`** (solo `divisible`): `lot_id`, `remaining_fraction` (0–1), `opened_at`, `reminder_date` (nullable).
- **`date_samples`**: `house_id`, `product_id`, `days_to_printed_date` (int), `printed_date_type`, `created_at`. Se inserta al crear un lote con `printed_date` y `purchased_at`. Sirve para sugerir fechas aprendidas (§7.4). Sobrevive aunque el lote se consuma.
- **`ticket_aliases`**: `house_id`, `raw_text_normalized`, `product_id`, `brand`. Recuerda que "LECHE SEMI HACEND 1L" = Leche (Hacendado).
- **`product_barcodes`** (fase 4): `house_id`, `barcode`, `product_id`, `brand`, `image_url`. Recuerda a qué producto de la casa corresponde cada código, aunque el lote se acabe. Se apunta solo (trigger) cada vez que se guarda un lote con código: a mano, con un ticket, al asignarlo o al llegar de otra casa. No forma parte de Deshacer.

### 5.4 Historial

- **`movements`**: `house_id`, `type`, `product_name` (copia, para que el historial no se rompa si se borra el producto), `details jsonb` (cantidad y unidad, para mostrarlas en el idioma de cada persona; zona, casa destino/origen), `undo_state jsonb` (**estado previo** para poder deshacer; no legible desde el cliente), `created_at`.
  - Tipos: `added`, `consumed`, `opened`, `adjusted`, `finished`, `moved_zone`, `moved_out`, `moved_in`, `frozen`, `thawed`, `discarded`, `cooked`, `ticket_applied`.
  - **Sin `user_id`** (principio 5).
  - Un movimiento entre casas genera `moved_out` en la origen y `moved_in` en la destino.

### 5.5 Fases posteriores

- **`push_subscriptions`** (fase 3): `user_id`, `endpoint`, `p256dh`, `auth`, `user_agent`. Una por móvil. Si en el móvil entra otra cuenta, la suscripción pasa a ella.
- **`shelf_life_guide`** (fase 3): `catalog_item_id` o `category`, `state` (`opened`|`frozen`|`thawed`|`cooked`|`closed_fridge`|`closed_pantry`), `min_days`, `max_days`, `note_es`, `note_en`, `source`. Sin días, la fuente desaconseja ese estado (por ejemplo, congelar huevos con cáscara). Se genera a partir de `src/content/conservation/shelf-life.json`.
- **`private.digest_log`** (fase 3): `user_id`, `house_id`, `day`. Lo ya avisado, para no repetir el aviso diario.
- **`private.ai_usage`** (fase 4): `user_id`, `day`, `kind` (`receipt`|`date`|`product`), `count`. Lecturas con IA de cada persona y día, para el límite diario (20 tickets, 150 fechas y 100 códigos nuevos).
- **`shopping_items`** (fase 6): `house_id`, `product_id` (nullable), `name`, `quantity_text`, `preferred_brand`, `checked`, `checked_at`, `origin` (`manual`|`finished`|`recipe`).
- **`recipe_favorites`** (fase 7): `user_id`, `house_id` (dónde se guardó; si se borra la casa, queda vacío), `title`, `title_normalized`, `recipe jsonb`. Una por título y persona.
- **`recipe_blocked`** (fase 7): `user_id`, `title`, `title_normalized`. Una por título y persona.
- **`private.ai_usage`** cuenta también las sugerencias de recetas (`kind` `recipe`, 20 al día).

### 5.6 Seguridad (RLS)

- Un usuario solo ve y edita filas de casas donde es miembro.
- Solo el `owner` puede renombrar o borrar la casa, generar invitaciones y expulsar miembros. Un editor puede salir de la casa.
- `catalog_items` y `shelf_life_guide`: lectura para usuarios autenticados, sin escritura desde el cliente.
- Favoritos, bloqueadas, preferencias y suscripciones push: solo su propio usuario.

### 5.7 Operaciones (funciones RPC en Postgres)

Todas validan pertenencia a la casa, son atómicas, registran un `movement` y devuelven su `id`.

| Función | Qué hace |
|---|---|
| `create_house(name)` | Crea la casa con sus 3 zonas, hace propietario a quien la crea y la deja activa. No registra movimiento |
| `add_lot(...)` | Crea lote (y producto si no existe) + `date_samples`. Desde la fase 4, también con código de barras y foto |
| `add_cooked_dish(...)` | Crea un táper: producto propio, lote y número de recipiente. Registra `cooked` |
| `consume(product_id \| lot_id, amount, zone_id?, all?)` | Resta aplicando FEFO; para `divisible`, primero termina unidades abiertas, después abre/cuenta cerradas según la acción. Con `zone_id` se limita a esa zona. Si piden más de lo que queda, consume lo que hay |
| `open_unit(lot_id \| product_id, reminder_date?)` | Pasa una unidad cerrada a abierta (100 %). En `count` separa la unidad en un lote propio; en `bulk` marca el lote entero |
| `set_remaining(opened_unit_id, fraction)` | Ajusta lo que queda; si llega a 0, la elimina (`finished`) |
| `update_opened_unit(opened_unit_id, ...)` | Edita las fechas de una unidad abierta. Registra `adjusted` |
| `adjust_quantity(lot_id, new_quantity)` | Corrección manual (único caso en que se envía un valor final; registra `adjusted`) |
| `update_lot(lot_id, ...)` | Edita los datos del lote: fechas (incluidas `frozen_at`, `thawed_at` y `reminder_date`), tipo de fecha, marca, número de recipiente, código de barras y foto. Registra `adjusted` |
| `move_lot(lot_id, quantity, target_zone_id, opened_unit_ids?, reminder_date?)` | Mueve entre zonas o casas. Si se mueve parte, divide el lote conservando fechas y marca. Mover al Congelador es congelar (`frozen`, fija `frozen_at`) y sacarlo es descongelar (`thawed`, fija `thawed_at`). Entre casas, empareja el producto destino por `catalog_item_id` o nombre normalizado; si no existe, lo crea (ver §7.5) |
| `discard(lot_id, quantity, opened_unit_ids?)` | Tirar (distinto de consumir) |
| `update_product(product_id, ...)` / `delete_product(product_id)` | Editan nombre, categoría, marca preferida y notas, o borran un producto sin existencias. No cambian el inventario, así que no registran movimiento |
| `apply_ticket(house_id, lines, purchased_at?, store?)` | Aplica las líneas confirmadas de la preview y guarda alias. Todas en una sola operación, con un único movimiento `ticket_applied` que se deshace entero (alias y lo tachado de la lista de la compra incluidos) |
| `match_ticket_lines(house_id, raw_texts)` | Las líneas de ticket que la casa ya conoce por sus alias. La usa `parse-receipt`. No registra movimiento |
| `claim_ai_use(kind)` | Cuenta una lectura con IA de quien llama y dice si cabe en su límite del día. La usan `parse-receipt`, `read-date` y `match-product` |
| `cook_recipe(house_id, title, items, dish?)` | Aplica los descuentos confirmados (`items`: producto y cantidad en su unidad, también partes de un envase) por FEFO y, opcionalmente, crea el táper con lo que sobró. Un único movimiento `cooked` con la receta, lo gastado y el táper, que se deshace entero |
| `save_recipe_favorite(house_id, recipe)` / `delete_recipe_favorite(id)` / `block_recipe(title)` / `unblock_recipe(id)` | Favoritas y recetas bloqueadas de quien llama. No registran movimiento |
| `undo_movement(movement_id)` | Restaura el estado previo guardado en `undo_state`. Solo movimientos de los últimos 2 minutos. Se rechaza si un movimiento posterior tocó los mismos lotes, para no pisar el cambio de otra persona. Si se deshace, el movimiento desaparece del historial. Un movimiento entre casas se deshace desde su salida (`moved_out`), que deshace también la entrada |
| `create_invite(house_id)` / `revoke_invite(invite_id)` | Crean o anulan una invitación. Solo el propietario. No registran movimiento |
| `join_house(code)` | Entra como editor con un código válido, lo gasta y deja la casa activa. Quien ya es miembro no lo gasta |
| `rename_house(house_id, name)` / `delete_house(house_id)` | Solo el propietario. Borrar se lleva el inventario y el historial de la casa |
| `list_house_members(house_id)` | Nombre, rol y fecha de entrada de cada miembro. No da acceso al resto del perfil |
| `leave_house(house_id)` / `remove_member(house_id, user_id)` | Salir o expulsar (solo el propietario). Si se va el propietario, la propiedad pasa al miembro más antiguo; si no queda nadie, la casa se borra. Quien se queda sin su casa activa pasa a otra de las suyas o a la bienvenida |
| `export_my_data()` / `delete_account()` | Exportan el perfil y las casas a JSON, o eliminan la cuenta con las reglas de §6 |
| `save_push_subscription(...)` / `delete_push_subscription(endpoint)` | Activan o desactivan las notificaciones en un móvil. No registran movimiento |
| `add_shopping_item(house_id, name?, product_id?, quantity_text?, preferred_brand?, origin?)` | Apunta en la lista de la compra. Lo que ya está pendiente (mismo producto o mismo nombre) no se repite. No registra movimiento |
| `update_shopping_item(item_id, patch)` / `delete_shopping_item(item_id)` / `clear_checked_shopping(house_id)` | Editan, tachan, quitan o borran lo comprado de la lista. No registran movimiento |
| `digest_batch()` / `claim_digest(...)` / `forget_push_subscription(endpoint)` | Solo para la Edge Function `daily-digest`, con la clave secreta: a quién avisar ahora y con qué fechas, apuntar lo avisado y olvidar suscripciones caducadas |

---

## 6. Navegación y pantallas

**Cabecera:** selector de casa activa (nombre + desplegable), botón **"?"** del tutorial (fase 9) y engranaje de Ajustes. En Recetas, también el corazón de las favoritas.

**Barra inferior:**
1. **Inventario**
2. **Avisos** (fase 3)
3. **＋** botón central: Añadir manualmente · Escanear código (fase 4) · Escanear ticket (fase 4)
4. **Compra** (fase 6)
5. **Recetas** (fase 7)

Las pestañas de fases futuras no se muestran hasta implementarse.

**Ajustes:** perfil, idioma, casas (crear, renombrar, invitar, unirse con código, miembros, salir), notificaciones, preferencias de recetas (fase 7), **Conservación y seguridad** (fase 3), **Movimientos** de la casa activa, **Mis datos** (exportar todo a JSON y eliminar la cuenta, fase 2), cerrar sesión.

Al eliminar la cuenta: las casas donde el usuario es el único miembro se borran; en las compartidas, si era `owner`, la propiedad pasa al miembro más antiguo.

### 6.1 Inventario

- Pestañas de zona: **Todo · Frigo · Congelador · Despensa**, y filtro **Restos** (tápers).
- Buscador arriba (difusa, ignora tildes, mayúsculas y plurales simples; busca también en sinónimos del catálogo).
- Orden: **fecha más próxima** (por defecto) · nombre · categoría.
- Vista **lista** (fase 1) y **tarjetas** 1 o 2 columnas (fase 5). La elección se recuerda.
- **Fila de producto:** icono · nombre · resumen de cantidad · fecha efectiva más próxima con color.
  - Ejemplos de resumen: "5 bricks + 1 abierto (60 %)", "12 huevos", "1,2 kg", "3 raciones".
  - Los tápers muestran su número de recipiente de forma destacada ("#3 Lentejas").
  - **No muestra la marca.**
- Gesto o botón rápido **−1** en la fila (aplica FEFO).
- Estado vacío amable con botón para añadir.

### 6.2 Detalle de producto

- Cabecera: icono/foto, nombre, categoría, total.
- **Lotes agrupados por fecha**, cada uno con: fecha y tipo, zona, cantidad, **marca** (aquí sí), estado congelado/descongelado.
- **Unidades abiertas** dentro de su lote, con slider rápido (¼ · ½ · ¾ · vacío) y cantidad exacta opcional.
- Acciones por lote: −1 · Abrir uno · Ajustar · Mover (zona o casa) · Congelar / Descongelar · Tirar · Editar.
- Sección **Marca preferida** y **notas de marca**, editables.
- Botón "Se ha acabado → añadir a la lista" (fase 6).

### 6.3 Añadir manualmente

1. Buscar en productos de la casa y en el catálogo base (o crear uno nuevo).
2. Cantidad según tipo (con valores por defecto del catálogo).
3. Zona (por defecto la del catálogo). Un lote añadido directamente al Congelador cuenta como congelado (`frozen_at` = hoy) y todas sus fechas se pueden editar.
4. Fecha impresa + tipo (caducidad / consumo preferente). **Vacía**, con chip aprendido si existe (§7.4) y botón **"Leer fecha con la cámara"** (fase 4, §10.2). Si se indica fecha, el tipo es obligatorio y no viene preseleccionado.
5. Marca (opcional, plegada bajo "Más detalles").
6. Botón "Escanear código de barras" para autocompletar (fase 4).

**Desde la fase 4, un único formulario** para añadir a mano, por código de barras y en cada línea del ticket; lo escaneado solo rellena campos:
- Cantidad con la unidad al lado: "6 [bricks ▾]", y debajo "Cada brick contiene [1] [l]". Con contenido, se gasta poco a poco (`divisible`); sin él, se cuenta entero (`count`); con kg, g, l o ml, a granel (`bulk`). Desaparece el selector "Cómo se cuenta".
- Un producto de la casa enseña cómo se cuenta, pero no se cambia aquí, para no mezclar cantidades (§7.5). Uno del catálogo empieza con sus valores y se pueden cambiar; uno nuevo lleva además nombre y categoría.
- Zona con botones, y en el Congelador, fecha de congelado (por defecto, la de compra), chip orientativo y fecha de aviso, también en el ticket.
- Fecha impresa, marca y código de barras a la vista. Ya no hay "Más detalles": la fecha de compra va al final en el alta y, en el ticket, es la del ticket.

Para tápers: nombre libre, raciones, fecha de cocinado (hoy por defecto), zona, **número de recipiente** (asignado automáticamente, con el texto "Escríbelo en la tapa") y chip orientativo de fecha de aviso (fase 3). Cada táper es una fila propia del inventario; mover solo una parte crea otro táper con un número nuevo.

La fecha de aviso se puede poner a mano y es opcional, al abrir y en tápers, también antes de que existan los chips.

### 6.4 Movimientos

Lista cronológica de la casa activa agrupada por día: "Se añadieron 6 bricks de Leche (Frigo)", "Se consumió 1 brick de Leche", "Se movieron 3 bricks de Leche a Casa de la playa", "Se congeló Pollo", "Se tiró Yogur". Sin nombres de personas.

### 6.5 Deshacer

Tras cualquier acción que modifique el inventario, aparece un aviso inferior de unos 5 segundos con **Deshacer**, que llama a `undo_movement`.

---

## 7. Reglas de negocio

### 7.1 Consumir (FEFO)

- `−1` sobre un producto resta del lote con fecha efectiva más próxima (sin fecha = al final).
- En `divisible`, "−1" significa **terminar una unidad**: si hay una abierta, se termina esa; si no, se resta una cerrada.
- En `bulk`, "−1" abre una hoja pequeña para indicar la cantidad consumida, con un botón "Todo".
- "Abrir uno" abre una unidad del lote más próximo a caducar.
- Puede haber varias unidades abiertas a la vez.

### 7.2 Fecha efectiva y estado

Para cada lote/unidad se calcula una **fecha efectiva**:
- Unidad abierta → su `reminder_date` si existe; si no, la `printed_date` del lote. Si tiene `reminder_date` y la `printed_date` de tipo `expiry` es anterior, manda la `printed_date`.
- Lote `bulk` o `count` abierto → igual que una unidad abierta, con el `reminder_date` del lote.
- Lote congelado (sin descongelar) → `reminder_date` si existe; si no, **sin fecha** (se muestra "Congelado desde dd/mm").
- Lote descongelado → `reminder_date` si existe; si no, la `printed_date`.
- Táper → `reminder_date`.
- Resto → `printed_date`.

Estado y color:
- **Caducado** (rojo): fecha efectiva < hoy y (tipo `expiry` o es `reminder_date`).
- **Revisar** (amarillo): `printed_date` de tipo `best_before` < hoy. Texto: "Pasado el consumo preferente: revisa antes de consumir".
- **Pronto** (naranja): fecha efectiva ≤ hoy + `notify_days_ahead`.
- **OK** (neutro).

Una fila de producto con varios lotes muestra el estado más grave y su fecha (Caducado > Revisar > Pronto > OK).

Implementarlo una sola vez (vista SQL o función compartida) y usarlo en inventario, avisos y notificaciones.

### 7.3 Chips orientativos (fase 3)

Al abrir, congelar, descongelar o crear un táper, se muestra un chip según `shelf_life_guide`, p. ej. "Orientativo: consumir en 3–4 días". Un toque fija `reminder_date = hoy + max_days`; otro toque lo quita. Sin tocar, queda vacío.

- "Hoy" es el día en que se abrió, congeló, descongeló o cocinó. Añadir algo directamente al congelador también es congelar.
- Los productos del catálogo usan sus propias filas de la guía; los productos propios y los tápers, las de su categoría. Sin fila, no hay chip.
- Si la fuente desaconseja ese estado, en lugar del chip se muestra el aviso, por ejemplo "Huevos con cáscara: no congelar".
- Mientras el propietario no haya revisado el contenido (§9), el chip dice que el plazo está pendiente de revisión.

### 7.4 Fechas aprendidas (fase 4)

- Para un producto con **≥ 3** `date_samples` del mismo tipo, sugerir `hoy + mediana(días)` como chip: "¿20 nov? (como sueles)".
- Aparece en el alta manual y en la preview del ticket. Nunca rellena el campo.
- Estadística simple, sin LLM.
- "Hoy" es el día de compra (hoy, salvo que se cambie o que el ticket traiga otra fecha), porque las muestras cuentan los días desde la compra.
- Cuentan las 10 compras más recientes de cada tipo. Con un número par, la mediana se redondea hacia abajo (la fecha más temprana). Si los dos tipos tienen bastantes muestras, se usa el más frecuente y, a igualdad, caducidad. Un toque pone fecha y tipo; otro, los quita.

### 7.5 Movimiento entre casas

- Se elige casa destino, zona y cantidad.
- Se conserva la fecha, el tipo de fecha, la marca y el estado (congelado, abierto).
- Requiere ser miembro de ambas casas.
- Como entre zonas, entrar en un congelador es congelar y salir de él, descongelar.
- Si el producto no existe en la casa destino, se crea con su forma de contar, su marca preferida y sus notas.
- Si en la casa destino hay un producto con el mismo nombre pero se cuenta de otra forma (por ejemplo, bricks de 500 ml frente a bricks de 1 l), no se mezclan: se pide renombrar uno de los dos.
- Un táper es siempre un producto propio y recibe el número de recipiente libre más bajo de la casa destino.
- Queda en el historial de las dos casas: "Se movió… a Casa de la playa" y "Llegó… desde Casa".

---

## 8. Avisos de caducidad (fase 3)

- **Pantalla Avisos:** secciones *Caducado* · *Revisar* · *Pronto* · *Abiertos* (con días desde la apertura), con acciones rápidas (consumir, tirar, ir al detalle).
- **Notificación push diaria** a **todos los miembros** de la casa con `notify_enabled = true`, a su `notify_hour` local.
  - Una sola notificación por casa y día, con resumen: "Casa · 2 caducan hoy, 3 en los próximos 2 días". Al pulsarla, abre la pantalla Avisos de esa casa.
  - No enviar si no hay nada que avisar.
  - Cuenta productos, como las filas del inventario: caducados, que caducan hoy y que caducan en los próximos `notify_days_ahead` días. "Revisar" (consumo preferente pasado) se ve en la pantalla Avisos, pero no se notifica cada día.
  - La hora es la de la zona horaria del perfil, que se toma del móvil al activar las notificaciones.
- Implementación: `pg_cron` cada hora → Edge Function `daily-digest` que selecciona los usuarios cuya hora local coincide y envía Web Push.
- En Ajustes: activar/desactivar, hora, días de antelación, botón "Enviar notificación de prueba".
- Explicar en la app que en iPhone hay que tenerla instalada en la pantalla de inicio para recibir avisos.

---

## 9. Conservación y seguridad (fase 3)

Sección informativa dentro de Ajustes (y enlazada desde los chips y desde la pantalla Avisos), en español e inglés.

**Contenido:**
1. **Temperaturas recomendadas** de frigorífico y congelador.
2. **Las fechas que importan:** caducidad, consumo preferente, después de abrir y fecha de congelación. Qué significa cada una y qué hacer cuando vence.
3. **Congelar y descongelar:** buenas prácticas, no recongelar lo descongelado, cómo descongelar de forma segura.
4. **Organización de la nevera** y separación de crudos y cocinados.
5. **Tiempos orientativos de conservación** por tipo de alimento (frigo cerrado, abierto, congelado, cocinado). Es la misma información que alimenta `shelf_life_guide`.
6. **Fuentes y actualización:** AESAN (aesan.gob.es), FoodSafety.gov y USDA FSIS (incluida su guía FoodKeeper), con la fecha de la última consulta.

**Reglas:**
- Redactar a partir de las fuentes oficiales, guardando en el repo las URL consultadas y la fecha (`src/content/conservation/SOURCES.md`).
- Si una cifra no se puede respaldar con una fuente, no se incluye.
- Marcar todo el contenido como **PENDIENTE DE REVISIÓN** hasta que el propietario lo confirme.
- Contenido en archivos de datos (JSON/Markdown) separados del código, para poder actualizarlo sin tocar componentes.
- Aviso visible: la información es orientativa y no sustituye a la etiqueta del producto.
- Las fuentes, cómo se consultó cada una y lo que falta están en `src/content/conservation/SOURCES.md`. FoodSafety.gov, FSIS y FoodKeeper bloquean la lectura automática, así que se usaron la tabla de la FDA (equivalente a la de FoodSafety.gov) y fichas oficiales de FSIS desde la imprenta del Gobierno de EE. UU.

---

## 10. Escaneo de ticket y lectura de fechas (fase 4)

### 10.1 Flujo del ticket
1. Foto con la cámara o desde la galería. Comprimir en el cliente (lado largo ~1600 px, JPEG).
2. Edge Function `parse-receipt` → modelo multimodal. Se le envía la imagen y la lista de productos y alias de la casa para facilitar el emparejamiento.
3. Respuesta en **JSON estructurado y validado** (Zod o similar):
   ```json
   {
     "store": "string|null",
     "date": "YYYY-MM-DD|null",
     "lines": [{
       "raw_text": "LECHE SEMI HACEND 1L",
       "name": "Leche semidesnatada",
       "matched_product_id": "uuid|null",
       "brand": "Hacendado|null",
       "is_food": true,
       "quantity": 6,
       "quantity_kind": "divisible",
       "unit_label": "brick",
       "content_amount": 1,
       "content_unit": "l",
       "suggested_zone": "fridge"
     }]
   }
   ```
   El modelo **no** devuelve fechas de caducidad.
4. **Preview** editable:
   - Casa destino (por defecto la activa).
   - Por línea: casilla (desmarcada si `is_food = false`), nombre, producto emparejado (cambiable), cantidad, zona, marca, **fecha vacía** + chip aprendido (§7.4), botón **"Escanear código de barras"** para autocompletar nombre, marca y foto.
   - Añadir línea a mano y eliminar líneas.
   - Botón **"Escanear fechas en cadena"** (§10.3).
5. Confirmar → `apply_ticket` → guarda alias (`ticket_aliases`) para próximos tickets.
6. Si existe lista de la compra (fase 6), marcar como compradas las líneas que coincidan.

**Errores:** si la lectura falla o devuelve JSON inválido, mostrar mensaje claro y permitir reintentar o pasar a alta manual. Controlar tamaño máximo de imagen.

**Cómo quedó (fase 4):**
- Un ticket largo se puede fotografiar en hasta 3 partes, que se leen juntas. Cada foto, como máximo 4 MB.
- El modelo recibe también el catálogo base, para que lo nuevo llegue con su icono, categoría y forma de contar. Los productos de la casa van con referencias cortas (`p1`, `p2`…) en lugar de su `uuid`, y la función las traduce; una referencia o un producto del catálogo que no existen se descartan.
- Además de lo de arriba, cada línea trae `catalog_item_id`, `category` y `from_alias`. Una línea que coincide con un alias de la casa (sin mayúsculas, tildes ni puntuación) se empareja con ese producto aunque el modelo diga otra cosa.
- Formato estructurado de la API (`output_config.format`) y validación con Zod en la función. Cantidades, textos y fechas se limitan después: la fecha de compra solo vale si es de este último año y no futura.
- La foto no se guarda. El borrador de la preview se guarda en el móvil hasta aplicarlo o descartarlo, por si la app se recarga al volver de la cámara.
- Si se cambia la casa destino en la preview, cada línea busca el mismo producto en la otra casa (por catálogo o nombre) y, si no lo tiene, se creará allí con la misma forma de contar.

### 10.2 Leer fecha con la cámara

- Foto (o recorte) de la zona del envase donde está impresa la fecha.
- Edge Function `read-date` → modelo multimodal. Devuelve `{ "date": "YYYY-MM-DD|null", "date_type": "expiry|best_before|null", "raw_text": "...", "confidence": "high|low" }`.
  - `expiry` si el texto indica caducidad ("fecha de caducidad", "consumir antes del"); `best_before` si indica consumo preferente ("consumir preferentemente antes del"). Si no se puede saber, `null` y el usuario elige.
  - Fechas incompletas (solo mes/año, habitual en conservas): usar el último día del mes e indicarlo.
- **Siempre se confirma antes de guardar:** se muestra la fecha leída en grande, con el texto reconocido debajo, y botones *Confirmar* · *Corregir* · *Repetir foto*. Si `confidence = low`, se resalta.
- Disponible en: alta manual, edición de lote y preview del ticket.
- El modelo devuelve año, mes y día por separado y la función compone la fecha: así "solo mes y año" siempre es el último día del mes. La respuesta añade `month_only` y `year_assumed`: si el envase no trae año, se supone el próximo en que cae ese día (o este, si fue hace menos de una semana) y la confianza pasa a `low`.
- La cámara se abre dentro de la app y sigue abierta entre productos en el escaneo en cadena. Si no hay permiso, se usa la cámara del sistema.

### 10.3 Escaneo de fechas en cadena

Para completar las fechas de un ticket sin ir línea a línea a mano:
1. Desde la preview, "Escanear fechas en cadena" recorre las líneas marcadas que no tienen fecha.
2. Para cada una muestra el nombre del producto ("Ahora: Leche semidesnatada · 3 de 9") con la cámara abierta.
3. Foto → lectura (§10.2) → *Confirmar* pasa automáticamente a la siguiente; *Saltar* la deja vacía.
4. Si una línea tiene varias unidades, la fecha se aplica a todo el lote; desde la preview se puede dividir en dos lotes con fechas distintas.
5. Al terminar (o al salir), vuelve a la preview con las fechas rellenas, todavía editables antes de confirmar el ticket.

---

## 11. Código de barras (fase 4)

- Escáner con `@zxing/browser` en una hoja inferior con vista de cámara.
- Consulta a Open Food Facts por código → nombre, marca, formato/cantidad, foto.
- Si no hay resultado: permitir rellenar a mano y guardar igualmente el código en el lote.
- Guardar `barcode` e `image_url` en el lote.
- Disponible desde: alta manual, preview del ticket y detalle de lote ("Asignar código").
- Open Food Facts se consulta desde el móvil (API v2, solo los campos necesarios), identificándose con la cabecera `X-User-Agent`, porque el navegador no deja cambiar el `User-Agent`. Así su límite de lecturas por minuto es el de cada persona y no el compartido de los servidores de Supabase.
- Solo EAN-13, EAN-8, UPC-A y UPC-E. El código también se puede escribir a mano.

**Identificar el producto (fase 4, a petición del propietario):** Open Food Facts suele dar el nombre en otro idioma ("Haricots verts extra-fins"). Al escanear desde ＋ o desde Añadir:
1. Si la casa ya conoce el código (`product_barcodes`), es ese producto. Sin Open Food Facts ni IA.
2. Si no, lo que dice Open Food Facts (nombres en todos los idiomas, marca, cantidad y categorías) va a la Edge Function `match-product`. Con Claude, lo empareja con un producto de la casa o del catálogo ("Judías verdes") o propone uno nuevo con un nombre genérico en español, su categoría, su forma de contar y su zona. Respuesta validada con Zod; el catálogo va en caché para que escanear varios seguidos sea más barato.
3. Se enseña para confirmar: "Usar este producto" abre el formulario de §6.3 ya rellenado, con el nombre de un producto nuevo editable. "Elegir otro producto" abre el buscador con el código ya leído.
4. Sin datos en Open Food Facts, o si la IA falla, se elige en el buscador como antes; el código se guarda igual.

Al asignar un código a un lote o a una línea del ticket, el producto ya está elegido: solo se recuerda el código (y, si la casa ya lo conocía, se usa su producto).

---

## 12. Vista de tarjetas (fase 5)

- Interruptor **Lista / Tarjetas** y, en tarjetas, **1 / 2 columnas**. Se recuerda la elección.
- **Imagen de la tarjeta:** foto del **lote con fecha efectiva más próxima** → si no tiene, foto del producto → si no, icono del catálogo o genérico por categoría.
- Si el producto tiene lotes de **varias marcas**, indicador pequeño "+N" en la esquina.
- En el **detalle**, carrusel deslizable con las fotos de cada marca.
- La tarjeta muestra: imagen, nombre, resumen de cantidad, chip de estado/fecha. Sin texto de marca.
- Imágenes de Open Food Facts por URL; fotos propias en Supabase Storage (comprimidas).

**Cómo quedó (fase 5):**
- En la barra del inventario, tres iconos: Lista · Tarjetas en dos columnas · Tarjetas en una columna, junto al orden. Ordenar por categoría agrupa también las tarjetas.
- La tarjeta lleva el número del táper ("#3") arriba a la izquierda y "+N" arriba a la derecha. No lleva −1: se toca para ir al detalle.
- Imagen de la tarjeta: si el lote que caduca antes no tiene foto ni la tiene el producto, se usa la de otro lote antes que el icono.
- Carrusel: una foto por marca, la del lote más próximo de esa marca, con la marca encima. Sin fotos de lotes, la del producto; sin ninguna, el icono de siempre.
- **Fotos propias:** "Añadir foto" en el detalle (foto del producto), "Foto" en cada lote y "Añadir foto" en el formulario de alta y del ticket (§6.3). Se reducen en el móvil a JPEG de 1000 px y se suben a un bucket privado (`photos`, como mucho 1 MB). Cada persona sube a su carpeta, y en la base de datos se guardan como `photo:<ruta>`, solo si la ruta es de quien la guarda.
- **Quién ve una foto propia:** quien la subió y los miembros de cualquier casa con un lote o producto que la use, también tras moverlo a otra casa. Se piden URL firmadas que valen una semana.
- **Sin conexión:** el service worker guarda las fotos (Open Food Facts y propias) hasta 21 días, como los datos. Al cerrar sesión o eliminar la cuenta, se borran del móvil.

---

## 13. Lista de la compra (fase 6)

- Una lista por casa, compartida y en tiempo real.
- Elemento: nombre, cantidad libre, **marca preferida** (visible aquí), casilla.
- Orígenes:
  - Manual.
  - Al terminar la última unidad de un producto: aviso "¿Añadir a la lista?".
  - Desde recetas (ingredientes que faltan).
- "Borrar comprados".
- Al aplicar un ticket, las líneas emparejadas se marcan como compradas.

**Cómo quedó (fase 6):**
- Pestaña **Compra** en la barra inferior, con el número de cosas pendientes.
- Arriba, un campo para escribir qué hace falta y otro, corto, para la cantidad ("2", "1 kg", "3 paquetes"). Al escribir aparecen sugerencias de los productos de la casa y del catálogo; tocar una la apunta enlazada a su producto.
- Lo apuntado a mano se enlaza solo con un producto de la casa si el nombre coincide, y hereda su marca preferida, que se puede cambiar en la propia lista sin tocar la del producto.
- Lo que ya está pendiente no se repite: avisa "Leche semidesnatada ya estaba en la lista".
- Primero lo pendiente, por orden de llegada; debajo, lo comprado, lo último arriba. Tocar cualquier parte de la fila la tacha (o la destacha); el lápiz abre la edición (qué, cantidad, marca, quitar). "Borrar comprados (N)" pide confirmación.
- **Al acabarse algo:** al consumir, terminar, tirar o ajustar a cero la última existencia de un producto, el aviso dice "Se ha acabado: Huevos." con los botones **A la lista** y **Deshacer**. No pregunta si ya está en la lista, ni con los tápers, ni al moverlo a otra zona o casa.
- En el **detalle de producto**: "Añadir a la lista de la compra" o, si ya está, un enlace "Ya está en la lista de la compra".
- **Ticket:** en la vista previa, las líneas que están en la lista llevan "En tu lista: se tachará". Al aplicarlo se tachan las que coinciden por producto o, sin producto enlazado, por nombre. Deshacer el ticket las deja pendientes otra vez.
- Tiempo real y sin conexión como el inventario: la lista se ve sin red, pero no se puede editar.

---

## 14. Recetas con IA (fase 7)

**Pantalla Recetas:**
- Slider de 3 posiciones: **Vaciar la nevera** · **Equilibrado** · **Inspiración libre**.
- Filtro opcional: chips (Pasta, Arroz, Legumbres, Ensalada, Carne, Pescado, Verdura, Cena ligera, Postre) + texto libre.
- Personas y tiempo máximo (opcionales).
- Botón "Sugerir".

**Edge Function `suggest-recipes`:**
- Entrada: inventario de la casa activa (nombre, cantidad, fecha efectiva, priorizando lo que caduca antes), modo del slider, filtros, `recipe_preferences` del usuario, títulos de sus últimos favoritos (máx. 10) y títulos bloqueados.
- Salida JSON validado: 3 recetas con `title`, `time_minutes`, `servings`, `ingredients[{name, amount_text, have, matched_product_id}]`, `steps[]`, `uses_expiring[]`.

**Acciones por receta:**
- ♥ **Favorito** (lista de Favoritos accesible desde la pantalla).
- **No me la vuelvas a sugerir.**
- **Añadir lo que falta a la lista** (fase 6).
- **He cocinado esto:**
  1. Preview editable de lo que se va a descontar (FEFO; cantidades editables; quitar líneas).
  2. Confirmar → `cook_recipe`.
  3. Pregunta "¿Te han sobrado raciones?" → crea táper con raciones, zona y chip de fecha.

**Preferencias:** texto libre editable en Ajustes ("no me gusta el cilantro", "intento comer menos carne roja"). Sin valoraciones con estrellas.

**Aviso visible** en la pantalla de recetas: las propuestas son generales y hay que comprobar ingredientes, alergias y preparación, especialmente en situaciones como el embarazo. La app no determina si un alimento es seguro.

**Cómo quedó (fase 7):**
- Pestaña **Recetas** en la barra inferior, con el corazón (Recetas favoritas) y el engranaje arriba. El aviso va encima del formulario.
- **Deslizador** de 3 posiciones, con una línea que explica cada modo. También se pueden tocar los nombres. Qué significa cada uno para la IA:
  - Vaciar la nevera: todo gira alrededor de lo que hay, empezando por lo que caduca antes; como mucho 2 cosas que falten, y menores (un condimento).
  - Equilibrado: sobre todo lo que hay, aprovechando lo que caduca pronto; como mucho 4 cosas que falten.
  - Inspiración libre: cualquier receta que encaje; lo que haya en casa, si viene bien.
- Tipo de plato (botones que se marcan, varios a la vez), "Algo más" (texto libre, por ejemplo "sin horno"), personas y tiempo máximo (15 a 90 min). Lo pedido se recuerda en el móvil.
- **Qué se envía a la IA:** lo que hay en casa con su cantidad, si está abierto, congelado o es un táper, y su fecha más próxima, ordenado por fecha. Lo caducado no se envía. Además, las preferencias, los títulos de las 10 últimas favoritas y los de las bloqueadas, en el idioma de cada persona. No se envía ningún dato personal.
- **Nada se da por hecho en casa**, ni sal ni aceite: lo que no está en el inventario cuenta como que falta. Solo el agua del grifo no falta.
- **Respuesta:** además de lo del SPEC, cada ingrediente de casa trae cuánto usa la receta (`use_amount`, en la unidad del producto) para rellenar "He cocinado esto". Lo bloqueado se descarta aunque el modelo lo proponga.
- **Cada receta:** título, tiempo, raciones, "Aprovecha: Leche, Huevos", ingredientes con ✓ si los hay o "Falta" / "En la lista", y los pasos plegados.
- Las últimas sugerencias de cada casa se guardan en el móvil: volver a la pantalla no hace otra petición.
- **"No me la vuelvas a sugerir"** la quita al momento. Se puede deshacer en Ajustes → Preferencias de recetas → "Volver a sugerir".
- **Favoritas:** personales y visibles desde todas las casas. La lista dice "tienes 4 de 6 ingredientes" según la casa activa. Cada ingrediente guarda el nombre y el producto del catálogo con los que se emparejó, para encontrar el equivalente en otra casa.
- **Añadir lo que falta a la lista (N):** apunta lo que falta y aún no está en la lista, con la cantidad si lleva números ("200 g" sí, "al gusto" no), con origen `recipe`.
- **He cocinado esto:**
  1. Una línea por ingrediente que hay en casa, con casilla para descontarlo o no, la cantidad de la receta ya puesta (editable) y lo que hay. Los litros y kilos se ven en ml y g, como en las recetas. Si se pide más de lo que hay, avisa y descuenta lo que hay. Debajo, lo que no se descuenta porque no está en casa.
  2. "¿Te han sobrado raciones?": "No, ya está" o "Sí, guardarlas en un táper" con nombre (el de la receta), raciones, Frigo o Congelador, número de recipiente y chip de fecha orientativo, que no se rellena solo.
  3. Se aplica todo junto con `cook_recipe`, con "Receta cocinada" y Deshacer. Si se acaba algo, "Se ha acabado: X." (o "Se han acabado: X e Y.") con "A la lista".
- Al cocinar, de un envase se gasta primero lo abierto y, si hace falta una parte de uno cerrado, se abre y queda abierto con el resto. Un táper también puede ser ingrediente: se gasta por raciones.
- **Historial:** "Se cocinó Tortilla francesa" y, debajo, "Huevos (4 huevos), Leche semidesnatada (100 ml) · Sobró: táper #2 (2 raciones)".
- **Ajustes → Preferencias de recetas:** texto libre de hasta 500 caracteres y la lista de bloqueadas.
- **Límite:** 20 sugerencias por persona y día. Los errores de la IA se explican con palabras de recetas.

---

## 15. Búsqueda semántica (fase 8)

- Solo si la búsqueda difusa se queda corta en el uso real.
- Embeddings por producto (nombre + sinónimos) en `pgvector`, calculados al crear o renombrar.
- Búsqueda híbrida: primero Fuse.js; si hay pocos resultados o de baja puntuación, consulta semántica.
- **Antes de implementar**, proponer al propietario el proveedor o modelo de embeddings (multilingüe, coste, latencia) y esperar su elección.

---

## 16. Internacionalización

- Archivos `src/locales/es.json` y `src/locales/en.json`.
- Idioma por defecto según el navegador; cambiable en Ajustes y guardado en `profiles.locale`.
- Se traducen la interfaz, el catálogo base (`name_es`/`name_en`) y el contenido de Conservación.
- Los nombres que escribe el usuario no se traducen.
- Fechas y números con formato según idioma.

---

## 17. Fases

Cada fase termina con la app desplegada y funcionando. **No empezar la siguiente sin confirmación del propietario.**

### Fase 0 · Base
- Proyecto Vite + React + TS + Tailwind, PWA instalable (iconos, manifest, splash), i18n ES/EN.
- Supabase: proyecto, migraciones en `supabase/migrations`, Auth (email + contraseña, sin enlace mágico: en iPhone abriría Safari y no la app instalada).
- Despliegue en GitHub Pages con GitHub Actions.
- `SETUP.md`: guía paso a paso para el propietario (trabaja en Windows y no ha configurado antes Supabase ni despliegues): crear proyecto en Supabase, aplicar migraciones, variables de entorno, secretos, activar GitHub Pages, instalar la PWA en iPhone y Android.
- **Aceptación:** puedo registrarme, iniciar sesión, cambiar idioma e instalar la app en el iPhone.

### Fase 1 · Inventario
- Crear una casa (con sus 3 zonas) en una pantalla única tras el primer inicio de sesión, con "Casa" como nombre propuesto. En la fase 2 esa pantalla añade "Unirme con código".
- Catálogo base sembrado.
- Productos, lotes, tipos de cantidad, fecha impresa + tipo, unidades abiertas, tápers con número de recipiente.
- Consumir (FEFO), abrir, ajustar, terminar, tirar, mover entre zonas.
- Congelar / descongelar con fechas (adelantado desde la fase 2).
- Marcas ocultas en la lista; marca preferida y notas.
- Vista lista, filtros por zona y Restos, orden, búsqueda difusa.
- Estado y colores (§7.2, sin chips todavía).
- Movimientos y Deshacer.
- **Aceptación:** puedo registrar "6 bricks del 1/10" y "6 bricks del 1/11", abrir uno, dejarlo al 60 %, consumir y ver los totales correctos; buscar "lehce" encuentra Leche.

### Fase 2 · Casas compartidas
- Crear varias casas, renombrar, borrar (owner).
- Invitar con código/enlace, unirse, roles, salir, expulsar.
- Tiempo real (Supabase Realtime) en inventario y movimientos.
- Mover entre casas (con división de lotes y emparejamiento de productos).
- SMTP propio para que todos los miembros reciban los emails de recuperación de contraseña.
- Consulta sin conexión (solo lectura).
- Mis datos: exportar a JSON y eliminar cuenta.
- **Aceptación:** dos móviles con cuentas distintas ven el mismo cambio en segundos; restar a la vez desde ambos deja la cantidad correcta.

### Fase 3 · Avisos y conservación
- Pantalla Avisos.
- Web Push: suscripción, `daily-digest` con `pg_cron`, ajustes, notificación de prueba.
- Sección Conservación y seguridad con fuentes (§9).
- `shelf_life_guide` y chips orientativos al abrir, congelar, descongelar y crear táper.
- **Aceptación:** recibo en el iPhone la notificación diaria a la hora elegida; los chips proponen plazos y no rellenan nada sin tocarlos.

### Fase 4 · Ticket y código de barras
- Escáner de códigos + Open Food Facts.
- Escaneo de ticket con preview completa (§10) y alias.
- Leer fecha con la cámara (§10.2) y escaneo de fechas en cadena (§10.3).
- Fechas aprendidas (§7.4).
- **Aceptación:** escaneo un ticket real de supermercado, corrijo dos líneas, desmarco el detergente, relleno las fechas con el escaneo en cadena y todo se añade correctamente; en el segundo ticket la leche se empareja sola.

### Fase 5 · Tarjetas con foto
- Vista de tarjetas 1/2 columnas, imágenes, "+N" y carrusel en detalle (§12).

### Fase 6 · Lista de la compra
- §13 completa.

### Fase 7 · Recetas
- §14 completa.

### Fase 8 · Búsqueda semántica
- §15, previa elección del proveedor de embeddings.
- **Aplazada** por decisión del propietario (2026-11-27): se pasó directamente a la fase 9. Si algún día se hace, el tutorial tendrá que explicarla.

### Fase 9 · Tutorial
- Añadida por el propietario el 2026-11-15. Va al final porque explica todas las funcionalidades, también las de las fases 6 a 8.
- La primera vez que alguien entra en la app, un tutorial le enseña la app y sus funcionalidades.
- Se puede volver a ver en cualquier momento con un botón **"?"** en la cabecera, al lado del engranaje de Ajustes.
- **Acordado con el propietario (2026-11-27):**
  - **Formato:** recorrido por la app real. Va pasando por las pantallas de verdad y resalta cada botón con un globo de texto. Lo que necesita productos (el −1, el detalle) se explica con un ejemplo dentro del globo.
  - **Quién lo ve:** cada persona una vez, también quienes ya usaban la app. Se apunta en su perfil (`tutorial_seen_at`), así que no vuelve a salir en otro móvil.
  - **Botón "?":** empieza por la pantalla en la que se está y sigue con las demás. Se puede cerrar en cualquier momento.
  - **Saltar:** en cada paso. Cuenta como visto y no vuelve a salir solo.

**Cómo quedó (fase 9):**
- **15 pasos:** bienvenida; en Inventario, la casa, el buscador, las zonas y Restos, la barra de vistas, cada producto (con ejemplo), el ＋ y Deshacer (con ejemplo); Avisos; en Compra, el formulario y la pestaña con su número; en Recetas, el deslizador y el corazón; Ajustes; y el final, que señala el botón "?".
- Cada paso abre su pantalla y oscurece todo menos lo que explica, con un borde de color. El globo va debajo o encima, donde quepa. Sin nada que señalar, va en el centro.
- Con la nevera vacía no hay barra de vistas: el globo sale en el centro y dice que aparecerá cuando haya productos.
- Botones: Atrás, Siguiente (Terminar en el último) y Saltar (Cerrar si se abrió con "?"). Escape también lo cierra. Mientras está abierto, lo de detrás no se puede tocar.
- **La primera vez** sale solo al entrar con una casa en una pantalla principal (no a mitad de un ticket) y con conexión, para poder apuntarlo. Si se cierra la app a medias, vuelve a salir la próxima vez.
- **Con "?"** no hay bienvenida: 14 pasos, empezando por la pantalla actual. Al cerrarlo se vuelve a la pantalla desde la que se abrió.
- El botón "?" está en Inventario, Avisos, Compra y Recetas, al lado del engranaje.

---

## 18. Fuera de alcance

- Publicación en App Store / Google Play.
- Historial con nombres de usuario.
- Edición sin conexión con sincronización posterior.
- Precios, gastos o estadísticas de compra.
- Valoraciones con estrellas de recetas.
- Chat entre miembros.

---

## 19. Forma de trabajar

- Mantener una sección **"Estado"** al final de este archivo (o `PROGRESS.md`) con lo hecho, lo pendiente y las decisiones tomadas.
- Migraciones de base de datos versionadas; nunca cambios manuales en producción sin migración.
- Tipos de TypeScript generados desde el esquema de Supabase.
- Tests al menos para: cálculo de fecha efectiva y estado, FEFO, división de lotes al mover, asignación de número de táper, fechas aprendidas y validación de respuestas de la IA.
- Ante cualquier ambigüedad del SPEC: preguntar, no suponer.
- Los commits y el push los hace el propietario. Claude propone el commit al final de cada fase.

---

## Estado

**Fase actual:** 9 · Tutorial. Código terminado, pendiente de aplicar la migración, publicar y confirmar en el iPhone. La fase 8 (búsqueda semántica) queda aplazada por decisión del propietario.

### Hecho

**Fase 9 · Tutorial**

- Recorrido de 15 pasos por las pantallas reales, con el elemento resaltado y ejemplos para lo que necesita productos (§17).
- Sale solo una vez por persona (apuntado en el perfil, también para quien ya usaba la app). Se puede saltar en cada paso.
- Botón "?" junto al engranaje en Inventario, Avisos, Compra y Recetas: empieza por esa pantalla.
- Tests: el perfil lo apunta solo para su dueño, contra Postgres real; el orden de los pasos con y sin "?". Recorrido en el navegador: sale solo, no deja tocar lo de detrás, cada paso en su pantalla con el globo dentro de la pantalla y sin tapar lo resaltado, Atrás, el ejemplo, Terminar y Saltar lo apuntan, no vuelve a salir, "?" desde Recetas y desde Compra, Escape, vuelta a la pantalla de origen, cerrar la app a medias, la barra de vistas con productos y en modo oscuro.

**Fase 7 · Recetas (confirmada)**

- Pestaña Recetas con el aviso, deslizador de 3 modos, tipo de plato, texto libre, personas y tiempo máximo (§14).
- Edge Function `suggest-recipes` con Claude: inventario sin lo caducado y ordenado por fecha, preferencias, favoritas y bloqueadas; respuesta validada con Zod, emparejada con los productos de la casa y sin las bloqueadas. Límite de 20 al día por persona.
- Cada receta muestra lo que hay y lo que falta según la casa activa, lo que aprovecha y sus pasos. Las últimas sugerencias se guardan en el móvil.
- Favoritas personales, visibles desde todas las casas, con su propia pantalla. "No me la vuelvas a sugerir", que se deshace en Ajustes.
- Añadir lo que falta a la lista de la compra.
- He cocinado esto: vista previa editable (casillas, cantidades, lo que hay), pregunta de las sobras y táper, todo en un único movimiento con Deshacer. Si se acaba algo, se ofrece apuntarlo.
- Ajustes → Preferencias de recetas. Mis datos incluye favoritas y bloqueadas.
- Tests: favoritas y bloqueadas (de cada persona, sin repetir, tras borrar la casa, al eliminar la cuenta), límite diario, `cook_recipe` (por unidades con FEFO, a granel, partes de un envase, envases enteros y una parte, lo casi vacío, menos de lo pedido, líneas repetidas, orden del historial, táper como ingrediente y como sobra, Deshacer, tiempo real, permisos y errores) contra Postgres real; la petición a la IA, la validación y los límites de la respuesta, y la lógica de la app (qué hay y qué falta, favoritas en otra casa, cantidades y unidades al cocinar). La petición a Claude se comprobó en Deno contra una API simulada (versión de API, formato estructurado y esfuerzo), y el recorrido completo en el navegador con dos móviles y respuestas de Claude preparadas.

**Fase 6 · Lista de la compra (confirmada)**

- Pestaña Compra con el número de pendientes, lista por casa compartida y en tiempo real (§13).
- Apuntar a mano con cantidad libre, con sugerencias de la casa y del catálogo, enlace automático al producto por nombre y sin repetir lo que ya está pendiente.
- Marca preferida visible y editable en cada elemento. Tachar (se ve al momento), editar, quitar y "Borrar comprados" con confirmación.
- "Se ha acabado: X." con "A la lista" al terminar la última existencia, y botón en el detalle del producto.
- El ticket tacha lo comprado, lo avisa en la vista previa y Deshacer lo devuelve a pendiente.
- Mis datos incluye la lista.
- Tests: apuntar, enlazar por nombre, no repetir, tachar, editar, quitar, borrar comprados, señal de tiempo real, permisos, borrar un producto sin perder su elemento de la lista, ticket que tacha por producto y por nombre, Deshacer y Mis datos, contra Postgres real; orden de la lista, "ya está en la lista" y qué productos se acaban. Recorrido en el navegador con dos móviles a la vez.

**Fase 5 · Tarjetas con foto (confirmada)**

- Vista de tarjetas en una o dos columnas, que se recuerda, con imagen, nombre, cantidad, fecha, "+N" marcas y número de táper (§12).
- Carrusel con la foto de cada marca en el detalle del producto.
- Fotos propias del producto, de cada lote y al añadir (también en el ticket), en un bucket privado de Supabase Storage, con permisos por casa.
- Las fotos se ven sin conexión y se borran del móvil al cerrar sesión.
- Tests: permisos del bucket contra Postgres real (subir solo a tu carpeta, ver solo si tu casa la usa, también tras mover un lote), qué fotos se pueden guardar, foto del producto, qué imagen lleva cada tarjeta, "+N" y carrusel. Recorrido en el navegador con Storage emulado.

**Fase 4 · Ticket y código de barras (confirmada, con `claude-sonnet-5-5`)**

- ＋ abre un menú: Añadir manualmente · Escanear código de barras · Escanear ticket.
- Escanear ticket: foto con la cámara o de la galería (hasta 3 partes si es largo), reducida en el móvil a 1600 px. Edge Function `parse-receipt` con Claude, respuesta validada con Zod y emparejada con los productos, el catálogo y los alias de la casa.
- Vista previa editable: casa destino, tienda y fecha de compra; por línea, casilla (lo que no es comida llega desmarcado), producto cambiable, cantidad, zona, marca, fecha con chip aprendido, leer fecha y código de barras; dividir en dos lotes, quitar y añadir líneas. Se aplica con `apply_ticket` en una sola operación, con Deshacer.
- Alias de ticket: lo confirmado se recuerda y el siguiente ticket lo empareja solo.
- Leer fecha con la cámara (Edge Function `read-date`) en el alta manual, la edición de lote y la vista previa, siempre con confirmación. Escaneo de fechas en cadena con "Ahora: … · 3 de 9", Confirmar pasa a la siguiente y Saltar la deja vacía.
- Código de barras con `@zxing/browser` y Open Food Facts en el alta manual, la vista previa y "Asignar código" en cada lote. Sin resultado, el código se guarda igualmente.
- Fechas aprendidas en el alta manual y la vista previa.
- Límite de 20 tickets y 150 fechas por persona y día. Errores claros: sin configurar, sin crédito, servicio saturado, foto ilegible o demasiado grande.
- El historial muestra "Se añadió un ticket de Mercadona con 9 productos" con la lista de productos. Mis datos incluye los alias.
- Tests: `apply_ticket`, alias, Deshacer del ticket entero, código y foto en lotes, límite diario y permisos contra Postgres real; validación de las respuestas de la IA, fechas aprendidas, borrador del ticket y Open Food Facts. La petición a Claude se comprobó en Deno contra una API simulada (versión de API, formato estructurado y errores), y el recorrido completo en el navegador con el SQL real, una cámara simulada que muestra un EAN-13 y respuestas de Claude preparadas.
- Corregido: al llegar a Añadir con un producto ya elegido (desde un producto agotado), "Cambiar" no dejaba elegir otro.

Segunda parte, tras la primera prueba del propietario:

- Identificar por código: la casa recuerda cada código (`product_barcodes`). Un código nuevo pasa por la Edge Function `match-product`, que con Claude empareja lo que dice Open Food Facts, en cualquier idioma, con un producto de la casa o del catálogo, o propone uno nuevo con nombre en español que se puede cambiar. "Elegir otro producto" si no es (§11).
- Un único formulario para añadir a mano, por código y en cada línea del ticket, con la unidad junto a la cantidad y el contenido de cada envase debajo. En el ticket se pueden poner también las fechas de congelado y de aviso (§6.3).
- Corregido: una lectura de la cámara que llegaba tarde, después de escribir otro código a mano, sustituía el resultado.
- Tests: códigos recordados (al añadir, con ticket, al asignar, al mover entre casas; permisos; Mis datos), ticket con congelador, límite de códigos nuevos, validación de la respuesta de `match-product` y lógica del formulario común. Recorrido en el navegador: "Haricots verts" → Judías verdes, código recordado sin IA, producto nuevo renombrado y unidades junto a la cantidad, en el alta y en el ticket.

**Fase 3 · Avisos y conservación (confirmada)**

- Pantalla Avisos (pestaña de la barra inferior): Caducado, Revisar, Pronto y Abiertos, con −1 o Terminado, Tirar y Ver.
- Notificación diaria: suscripción por móvil, Edge Function `daily-digest` cada hora con `pg_cron`, una por persona, casa y día, en su idioma y su zona horaria.
- Ajustes → Avisos y notificaciones: activar o desactivar en cada móvil, hora, días de antelación, notificación de prueba (Edge Function `send-test-push`) y explicación del iPhone.
- Conservación y seguridad: contenido en `src/content/conservation` con la fuente de cada frase y de cada plazo, marcado como pendiente de revisión.
- `shelf_life_guide` y chips orientativos al abrir, congelar, descongelar, guardar un táper y añadir al congelador.
- La regla de estado vive en `supabase/functions/_shared/dateStatus.ts` y la usan la app y la notificación diaria.
- Tests: suscripciones, quién recibe el aviso según su hora y zona horaria, una sola vez al día, permisos, resumen y textos, plazos y su migración, y el envío Web Push cifrado, comprobado en Deno.
- Corregido: un producto agotado salía en Añadir como "Ya en tu casa" y no había forma de eliminarlo si se había consumido desde la lista. Ahora sale como "Sin existencias", con su botón de eliminar.

**Fase 2 · Casas compartidas (confirmada)**

- Varias casas: crear, cambiar desde el selector de la cabecera, renombrar y borrar (propietario).
- Invitaciones con código o enlace, de un solo uso y válidas 7 días. Unirse desde la bienvenida o desde Ajustes → Casas.
- Miembros con su rol, salir y expulsar. La propiedad pasa al miembro más antiguo.
- Tiempo real en inventario, historial, casas y miembros. A quien expulsan, la app lo saca de la casa al momento.
- Mover entre casas, con división de lotes, emparejamiento de productos y Deshacer de las dos partes.
- Consulta sin conexión, con el aviso "Sin conexión — solo lectura" y las acciones de edición desactivadas.
- Mis datos: exportar a JSON y eliminar la cuenta.
- Guía para enviar los correos de Supabase con Gmail (paso 11 de `SETUP.md`).
- Tests contra Postgres real: invitaciones, roles, salidas, señal de tiempo real, mover entre casas, Mis datos y concurrencia con varias conexiones.
- Corregido un fallo de la fase 1: deshacer un movimiento con unidades abiertas que se había fusionado con otro lote podía fallar.

**Fase 1 · Inventario (confirmada)**

- Casas, zonas y pantalla de bienvenida para crear la primera casa.
- Catálogo de 197 alimentos en `supabase/seed/catalog.json`; `npm run catalog:migration` lo convierte en migración.
- Productos, lotes, tipos de cantidad, fecha impresa y tipo, unidades abiertas y tápers con número de recipiente.
- Consumir (FEFO), abrir, ajustar, terminar, tirar, mover entre zonas, congelar y descongelar, todo con funciones atómicas.
- Vista lista, filtros por zona y Restos, orden, búsqueda difusa, estado y colores.
- Detalle de producto, marca preferida y notas, renombrar y eliminar.
- Movimientos agrupados por día y Deshacer.
- Tests contra Postgres real: fecha efectiva, FEFO, división de lotes, números de táper, Deshacer y permisos.

**Fase 0 · Base (confirmada)**

- Proyecto Vite + React + TypeScript + Tailwind con modo oscuro y zonas seguras.
- PWA instalable: manifest, service worker, iconos y pantallas de arranque de iPhone en claro y oscuro.
- i18n ES/EN con claves tipadas. El linter rechaza textos escritos a mano en los componentes.
- Auth con email y contraseña: registro, inicio y cierre de sesión, recuperación de contraseña.
- Ajustes: perfil, idioma guardado en `profiles.locale` y cerrar sesión.
- Migración de `profiles` con RLS, `GRANT` explícitos y creación automática al registrarse.
- Despliegue con GitHub Actions y guía en `SETUP.md`.
- Tests: migraciones y RLS contra Postgres real (PGlite, sin Docker), traducciones y errores de Auth.

### Pendiente

- **Revisión del propietario:** comprobar el contenido de conservación con sus fuentes (`src/content/conservation/SOURCES.md`) y poner `reviewed: true` en `review.json`. Faltan los lácteos abiertos, sin fuente accesible.
- **Fase 9:** aplicar la migración (`npm run db:push` y `npm run db:types`), publicar y comprobar en el iPhone. No hay funciones ni secretos nuevos.
- **Fotos sin usar:** una foto propia que ya no usa ningún lote ni producto se queda en Storage, aunque nadie más que quien la subió puede verla. No se borra al quitarla, porque un lote dividido o movido comparte la misma foto. Si algún día ocupa demasiado, se puede añadir un limpiador.
- **Fase 8 · Búsqueda semántica:** aplazada por decisión del propietario. Si se retoma, antes hay que elegir el proveedor de embeddings (§15) y añadir su paso al tutorial.

### Decisiones tomadas (2026-11-09)

Ya incorporadas en las secciones correspondientes del SPEC, salvo las que solo aparecen aquí:

**Fases 0 y 1**

- **Registro:** confirmación por email desactivada. El registro se abre solo mientras se da de alta la familia y luego se cierra desde Supabase. El email integrado de Supabase solo llega a miembros del equipo (2 por hora), así que el SMTP propio llega en la fase 2.
- **Hosting:** repo público, porque GitHub Pages gratis lo exige. No contiene secretos.
- **Claves de Supabase:** `publishable` y `secret`.
- **Nombre:** "Nevera digital" ("Digital Fridge" en inglés), "Nevera" bajo el icono. Icono provisional.
- **Lotes idénticos:** se fusionan si coinciden en producto, zona, fecha, tipo de fecha, marca y estado.
- **Productos sin existencias:** salen del inventario, pero siguen en el buscador de Añadir con su marca y sus notas.
- **Idioma del catálogo:** cada persona ve los productos del catálogo en su idioma, salvo que se hayan renombrado.
- **Catálogo:** el script convierte el JSON en una migración, así no hace falta usar claves secretas para cargarlo.
- **Permisos en Supabase:** cada migración declara sus `GRANT`, porque los proyectos nuevos ya no exponen las tablas automáticamente.
- **Enlaces de email:** flujo `implicit` de Supabase Auth, porque con PKCE la recuperación de contraseña fallaría al pedirla desde la app instalada y abrir el enlace en Safari.
- **TypeScript 6:** el linter (`typescript-eslint`) todavía no soporta la versión 7.
- **`npm audit`:** avisos moderados y bajos solo en herramientas de desarrollo (`eslint`, `workbox-build`). No llegan al móvil, y el arreglo automático bajaría versiones mayores, así que se dejan como están.
- **Estado y fecha efectiva:** la fecha efectiva se calcula en SQL, porque FEFO la necesita en el servidor. El estado (colores) se calcula en `src/domain/status.ts`, porque depende del día de hoy y debe ser correcto sin conexión. Cada regla está implementada una sola vez.
- **Escrituras:** el cliente solo lee las tablas. Todo cambio del inventario pasa por funciones, que bloquean la fila del producto para que dos personas no se pisen.
- **Productos del catálogo:** al añadirlos, cómo se cuentan va plegado en "Más detalles", porque los valores por defecto suelen servir.
- **Eliminar producto:** solo sin existencias, desde su detalle. No estaba en el SPEC, pero sin ello una errata al crear un producto se quedaría para siempre en el buscador de Añadir.

**Fase 2**

- **Tiempo real:** la base de datos solo avisa de que algo ha cambiado (`house_changes`), y cada móvil vuelve a leer sus datos con sus permisos de siempre. Así el canal nunca lleva datos (tampoco `undo_state`), y se evita que Realtime no aplique las reglas de acceso ni los filtros a los borrados. El perfil también se escucha, para que a quien expulsan la app lo saque al momento.
- **Sin conexión:** lo último que se vio se guarda en el móvil (IndexedDB), por separado para cada cuenta, durante 20 días. Se borra al cerrar sesión. Si el token ha caducado y no hay red, se usa la sesión guardada para consultar. Sin conexión no se puede editar nada, ni Deshacer.
- **Invitaciones:** solo las ve y gestiona el propietario. Unirse lleva directamente a la casa. Quien abre un enlace sin haber entrado puede iniciar sesión o registrarse, y después se le propone el código.
- **Miembros:** los demás solo se ven por su nombre, mediante una función. El resto del perfil sigue siendo privado.
- **Acciones sin vuelta atrás:** borrar una casa pide escribir su nombre, y eliminar la cuenta, la palabra ELIMINAR. A quien está solo en una casa no se le ofrece "Salir", porque sería borrarla: se le ofrece "Borrar la casa".
- **Eliminar la cuenta:** es una función de la base de datos, no una Edge Function. Todo ocurre en una sola transacción y sin claves secretas.
- **Correo:** Gmail con contraseña de aplicación, que no necesita dominio propio y basta para una familia. Si algún día hay dominio, se puede cambiar a un servicio de envío como Brevo o Resend sin tocar el código.
- **Exportar:** en el móvil, el archivo se guarda con Compartir → Guardar en Archivos; en el ordenador, se descarga.

**Fase 3**

- **Fuentes de conservación:** FoodSafety.gov, FSIS y FoodKeeper bloquean la lectura automática. Se usaron la tabla de la FDA y fichas oficiales de FSIS de la imprenta del Gobierno de EE. UU., además de AESAN. Dos datos salen del extracto del buscador y están marcados para verificar. Sin fuente, no hay chip: por eso los lácteos abiertos no tienen.
- **Qué notifica el aviso diario:** caducados, que caducan hoy y próximos, contados por producto. "Revisar" no se notifica cada día, para no repetir lo mismo a diario con algo que sigue siendo seguro.
- **Zona horaria:** se toma del móvil al activar las notificaciones, para que llegue a la hora local también fuera de la península.
- **Envío:** Edge Functions con `@supabase/server` y `@negrel/webpush`. La tarea horaria llama con la clave secreta, guardada en el Vault de Supabase; las claves VAPID son secretos de las Edge Functions. Nada de eso está en el repo.
- **Notificación de prueba:** va solo al móvil desde el que se pide.
- **Cerrar sesión:** el móvil deja de recibir las notificaciones de esa cuenta.
- **Ajustes del perfil:** se ven cambiados al momento y, si el servidor los rechaza, vuelven atrás.

**Fase 4**

- **Modelo de IA:** `claude-opus-5-5` recomendado, en el secreto `ANTHROPIC_MODEL`; `claude-sonnet-5-5` cuesta la mitad. Se cambia sin tocar el código. SDK oficial `@anthropic-ai/sdk` 1.7.0, fijado (la 1.8.0 tenía menos de un día).
- **Límite diario por persona:** 20 tickets y 150 fechas, para que un fallo que repitiera peticiones no dispare la factura. No estaba en el SPEC.
- **Varias fotos por ticket:** hasta 3 partes, porque a 1600 px un ticket muy largo queda ilegible en una sola foto.
- **Catálogo en la lectura:** el modelo empareja también con el catálogo base y propone la categoría, para que lo nuevo no llegue como "Otros".
- **Alias:** mandan sobre el modelo. Deshacer un ticket devuelve los alias a como estaban, salvo que otro ticket posterior los haya cambiado.
- **Un movimiento por ticket:** `ticket_applied` con la tienda y la lista de productos, en vez de uno por línea.
- **Fecha aprendida:** se cuenta desde el día de compra, que en un ticket es el suyo. Detalles en §7.4.
- **Open Food Facts desde el móvil**, con la cabecera `X-User-Agent`. Lo encontrado por código se reconoce por los lotes de la casa con ese código; no se añadió una tabla de códigos aparte.
- **Fotos de Open Food Facts:** solo direcciones `https`, comprobado también en la base de datos. Si no cargan, no se muestran.
- **Cámara:** dentro de la app (sigue abierta en el escaneo en cadena); si no hay permiso, la del sistema. El escáner solo se descarga al abrirlo.
- **Borrador del ticket en el móvil:** sobrevive a recargar la app y no se paga otra lectura. Se borra al aplicar o descartar. Un borrador de la primera parte (formato anterior) se descarta.
- **Identificar por código con IA (segunda parte):** solo la primera vez que la casa ve un código, porque después lo recuerda. Límite propio de 100 al día. El catálogo va en caché de Claude, porque al vaciar la compra se escanean varios seguidos. Se reconoce por catálogo o por el producto de la casa; ante la duda, se propone un producto nuevo: un producto nuevo se corrige fácil, un emparejamiento equivocado no.
- **Códigos recordados con un trigger sobre los lotes**, en vez de en cada función: así se apuntan igual al añadir, con ticket, al asignar el código o al mover entre casas. El último producto con ese código es el que vale. No entran en Deshacer, como algo aprendido.
- **Formulario único:** "Cómo se cuenta" desaparece. La unidad elegida y el contenido de cada envase lo deciden: con contenido, `divisible`; sin él, `count`; con kg, g, l o ml, `bulk`. La zona son botones, como ya era en el ticket.

**Fase 5**

- **Fotos propias en un bucket privado**, con URL firmadas, y no en uno público: las URL públicas no caducan y cualquiera con el enlace vería la foto. Los permisos siguen a la casa que usa la foto, no a la persona, para que al mover un lote la foto se vea en la casa nueva.
- **Dónde se hacen fotos propias:** del producto (fallback de la tarjeta), de cada lote (el carrusel es por marca, así que cada envase puede tener la suya) y al añadir. En el SPEC solo constaba que van a Storage.
- **Una foto propia solo la puede enlazar quien la subió:** así nadie puede usar la ruta de la foto de otra persona para verla desde su casa.
- **La tarjeta no lleva −1:** el SPEC enumera lo que muestra y no incluye acciones. La lista sigue teniéndolo.
- **Vista con iconos:** Lista, dos columnas y una columna en un solo grupo, para que quepa en una fila con el orden.
- **Los códigos de barras solo recuerdan fotos de Open Food Facts**, no las propias.

**Fase 6**

- **Editar la lista no es un movimiento:** no entra en el historial ni tiene Deshacer, como renombrar un producto. Lo que sí se deshace es lo que hace un ticket en la lista, porque va dentro de su movimiento.
- **Cuándo se ofrece "A la lista":** al quedarse sin existencias por consumir, terminar, tirar o ajustar, porque es cuando se ha gastado. No al moverlo a otra zona o casa, ni con los tápers, que no se compran. No pregunta si ya está pendiente.
- **Sin repetidos:** apuntar algo que ya está pendiente (mismo producto o mismo nombre, sin distinguir mayúsculas ni tildes) no crea otro elemento. Si ya está tachado, sí se apunta de nuevo.
- **Enlace por nombre:** lo escrito a mano se enlaza con el producto de la casa del mismo nombre, para que el ticket lo tache y el aviso no lo pregunte dos veces. Si se borra el producto, el elemento sigue en la lista sin enlace.
- **El ticket tacha, no borra:** lo comprado queda tachado para revisarlo, y se borra con "Borrar comprados". Añadir a mano o por código no tacha nada: solo el ticket confirma que se ha comprado.
- **La marca de la lista es del elemento:** al apuntarlo se copia la marca preferida del producto, y cambiarla en la lista no cambia la del producto.
- **El aviso al acabarse algo** dura 8 segundos en vez de 5, para dar tiempo a decidir. El botón dice "A la lista" y no "Añadir", para no confundirlo con el botón de los formularios de alta, que puede estar en pantalla a la vez.

**Fase 9** (formato, quién lo ve, el botón "?" y Saltar, decididos con el propietario el 2026-11-27)

- **No sale a mitad de algo:** solo en Inventario, Avisos, Compra o Recetas. Así no interrumpe un ticket ni un alta.
- **Sin conexión no sale solo**, porque no se podría apuntar que se vio y volvería a salir. Con "?" sí se puede ver sin conexión.
- **Se apunta al terminarlo o saltarlo**, no al empezar: si se cierra la app a medias, vuelve a salir.
- **Un ejemplo en vez de un producto de verdad** para el −1 y Deshacer, porque la primera vez la nevera está vacía y el tutorial no debe tocar el inventario.
- **El paso de la barra de vistas cambia de texto** según haya productos o no.
- **Al cerrarlo se vuelve a donde se estaba.** Por ejemplo, si se cierra en Ajustes un tutorial abierto desde Compra, se vuelve a Compra.
- **El diálogo es modal** (`<dialog>`): el lector de pantalla lee el paso, el foco va al botón principal y lo de detrás queda inactivo.

**Fase 7** (decididas con el propietario el 2026-11-17: favoritas personales en todas sus casas y nada de básicos supuestos)

- **Favoritas personales, visibles en todas las casas de quien las guarda**, y no compartidas con la casa. `house_id` solo dice dónde se guardó.
- **Nada se da por hecho en casa:** sal, aceite y especias cuentan como que faltan si no están en el inventario. Solo el agua del grifo no cuenta, porque no se compra.
- **Lo caducado no se envía a la IA**, para que no proponga usarlo: la app no decide si algo se puede comer. Lo de consumo preferente pasado sí se envía, marcado, porque suele seguir siendo comestible y es lo primero que hay que gastar; el aviso de la pantalla pide comprobarlo.
- **Cantidades para cocinar:** la IA dice cuánto usa de cada producto de casa en su unidad, para rellenar la vista previa. Con otro producto (una favorita en otra casa) no se aprovecha esa cantidad: queda 1 unidad, o vacío si va al peso.
- **Partes de un envase:** 200 ml de un brick de 1 l abren el brick y lo dejan abierto al 80 %, en vez de gastar un brick entero.
- **Las sobras se preguntan antes de aplicar:** así lo cocinado y el táper son un único movimiento con un único Deshacer. El SPEC ponía la pregunta después de confirmar; el orden en pantalla es el mismo.
- **Un táper puede ser ingrediente** (por ejemplo, unas lentejas recalentadas), y se gasta por raciones.
- **Un movimiento `cooked` con la receta**, en vez de un tipo nuevo: el tipo ya estaba en el SPEC, y el historial distingue la receta del táper suelto.
- **Modelo:** el mismo `ANTHROPIC_MODEL` que el ticket, con esfuerzo medio (`effort: medium`): basta para proponer recetas, y tarda y cuesta menos que el alto, que es el de Sonnet 5.5 por defecto. Límite de 20 sugerencias por persona y día. No estaba en el SPEC.
- **Las últimas sugerencias se guardan en el móvil, por casa**, como el borrador del ticket: volver a la pantalla no cuesta otra petición.
- **"No me la vuelvas a sugerir" no pide confirmación**, porque se deshace en Ajustes.
