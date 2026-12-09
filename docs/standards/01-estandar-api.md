# Estándar de APIs

Documento normativo. Aplica a toda API nueva y a toda superficie nueva de una
API existente.

Casi cada regla de acá salió de un error concreto en producción. La causa está
citada, porque una regla sin causa se salta en el primer sprint apretado.

**Alcance.** Las secciones 1 a 6 son de contrato y aplican sin importar el
stack. Las 7 a 10 son de implementación y asumen Laravel; en otro stack se
traduce el principio, no la sintaxis.

---

## 0. Lo no negociable

Si algo de esta lista falta, la entrega se rechaza sin más revisión.

1. Ninguna ruta que escriba en base de datos accesible sin autenticación.
2. Ningún endpoint de mantenimiento expuesto por HTTP. Van en comandos de consola.
3. Un solo formato de respuesta y de error, aplicado de forma centralizada.
4. Ningún modelo del ORM serializado directamente a la respuesta.
5. Toda entrada validada antes de tocar lógica de negocio.
6. Todo secreto fuera del repositorio.
7. Pruebas de los caminos de autorización, no solo del camino feliz.

---

## 1. Versionado

**URI con prefijo:** `/api/v1/...`. Sin excepciones, ni "esta ruta es simple".

> Causa: en el proyecto anterior solo dos rutas vivían bajo `prefix('v1')` y el
> resto colgaba de la raíz. No había v1; había "la API", y cualquier cambio era
> potencialmente incompatible con alguien.

**Qué es un cambio incompatible:** eliminar o renombrar un campo, cambiar su
tipo, cambiar el significado de un valor de enumeración, volver requerido un
parámetro opcional, cambiar un código HTTP de éxito.

**Qué no lo es:** agregar un campo, agregar un parámetro opcional, agregar un
valor a una enumeración documentada como extensible, agregar un endpoint.

**Cláusula obligatoria en la documentación al integrador:** debe ignorar campos
desconocidos y no asumir un conjunto cerrado de valores de enumeración. Sin esa
cláusula, el primer campo nuevo rompe a alguien y v2 nace a los tres meses.

**Retiro de una versión:** cabeceras `Deprecation` y `Sunset` (RFC 8594) más
registro de uso por cliente. Se retira cuando el registro muestre cero tráfico
**y** haya vencido el plazo. Las dos condiciones.

---

## 2. Formato de respuesta

```jsonc
// Éxito
{ "data": { }, "meta": { "request_id": "..." } }

// Colección
{ "data": [ ], "meta": { "request_id": "...", "pagination": { "page": 1, "per_page": 20, "total": 143, "total_pages": 8, "has_more": true } } }

// Error
{ "error": { "code": "CONTRACT_NOT_FOUND", "message": "...", "details": { } }, "meta": { "request_id": "..." } }
```

Reglas:

- **Sin bandera `success`.** El código HTTP ya comunica el resultado. Dos
  fuentes de verdad invitan a que alguien devuelva `200` con `success: false`.
- **`data` y `error` son mutuamente excluyentes** por construcción, no por
  convención.
- **`meta` siempre es un objeto**, incluso vacío.
  > Causa: un `array_filter` sobre un `meta` sin valores producía `[]` en lugar
  > de `{}`. Un cliente tipado que espera un objeto ahí revienta al parsear.
- **`request_id` siempre presente**, incluso `null`. Un campo que a veces no
  está obliga al cliente a programar defensivamente alrededor de nuestro
  registro de eventos.
- **La paginación usa nombres propios**, no los del ORM. Si mañana cambia el
  paginador, el contrato no se mueve.
- **Fechas en ISO-8601 con zona.** Sin esto cada cliente adivina el formato.

---

## 3. Errores

**Un solo punto de conversión** de excepción a respuesta HTTP.

> Causa: en el proyecto anterior el mismo cliente recibía tres formatos
> distintos — `{success, body}` del helper de éxito, `{success, message}` del de
> error, y `{message, errors}` del validador, que no pasaba por ninguno.

**El código de error es parte del contrato público.** Estable, en inglés,
`SCREAMING_SNAKE`. El `message` es para humanos y puede cambiar o traducirse; el
`code` no.

Mínimo obligatorio:

| Código                | HTTP |
| --------------------- | ---- |
| `VALIDATION_FAILED`   | 422  |
| `UNAUTHENTICATED`     | 401  |
| `FORBIDDEN`           | 403  |
| `RESOURCE_NOT_FOUND`  | 404  |
| `ENDPOINT_NOT_FOUND`  | 404  |
| `RATE_LIMIT_EXCEEDED` | 429  |
| `NOT_IMPLEMENTED`     | 501  |
| `INTERNAL_ERROR`      | 500  |

Reglas:

- **Ningún controlador construye una respuesta de error a mano.** Lanza una
  excepción de negocio y el conversor central la traduce. Así el contrato no
  depende de la disciplina de cada persona.
- **En producción nunca se filtra el mensaje interno.** Puede contener nombres
  de tabla, rutas del sistema de archivos o fragmentos de SQL. El `request_id`
  es lo que permite correlacionar con el registro al dar soporte.
- **El código debe distinguir causas que el cliente resuelve distinto.** "No
  existe", "existe pero tu plan no lo incluye" y "existe pero tu credencial no
  lo incluye" son tres códigos, no uno.
  > Causa: devolver 404 cuando un módulo está deshabilitado manda al integrador
  > a depurar su URL. Un 403 con código lo manda a hablar con comercial.
- **El mismo error para causas que no debe poder distinguir.** Credenciales
  inválidas, usuario inexistente y usuario inactivo son un solo
  `INVALID_CREDENTIALS`. Distinguirlos permite enumerar cuentas.

**Cada excepción incluye contexto accionable en `details`.** `attempts_remaining`
en un código errado, `available_channels` cuando el canal pedido no existe,
`permission` en un 403. Un error que solo dice "no autorizado" genera una llamada
a soporte.

---

## 4. Autenticación y audiencias

**Una audiencia es un conjunto de consumidores con el mismo modelo de acceso a
datos.** Personal interno, cliente final y sistemas de terceros son tres.

Reglas:

- **Cada audiencia tiene su propio grupo de rutas**, no un filtro dentro del
  controlador.
  > Causa: el personal ve por alcance de equipo y el cliente final solo sus
  > propios datos. Si comparten grupo, un error en una política expone datos de
  > un cliente a otro. La separación en el borde hace que un descuido no se
  > convierta en fuga.
- **La audiencia se deriva del servidor, nunca se acepta del cliente.** Si el
  consumidor pudiera pedir su propia audiencia, la frontera no existe.
- **Un token, una audiencia.** Nunca uno con ambas. Un usuario que pertenece a
  dos elige al autenticarse y recibe tokens separados.
- **Los sistemas de terceros no se autentican como usuarios.** Un tercero es un
  sistema: atarlo a una cuenta de persona significa que el día que esa persona
  rota su clave o sale de la compañía, la integración cae.
- **Firma HMAC para terceros, no clave estática.** Una clave viaja igual en cada
  petición y quien la capture puede reproducirla. Con HMAC el secreto no viaja:
  viaja una firma atada al cuerpo y a un momento.
- **Comparación de firmas en tiempo constante**, y recorriendo todos los
  candidatos. Cortar en el primer acierto hace que el tiempo de respuesta revele
  cuál coincidió.
- **Rotación con ventana de gracia.** El secreto anterior sigue válido un plazo
  definido, para que el tercero despliegue cuando pueda y no cuando nosotros
  rotamos. Sin esto, la rotación exige coordinar una ventana con cada integrador
  y en la práctica nunca se hace.
- **Límite de peticiones por audiencia, con la clave incluyendo al inquilino.**
  Un tercero haciendo una carga masiva no puede degradar la app de un cliente
  final, y una cuenta grande no puede consumir la cuota de una pequeña.

**El límite de intentos de autenticación debe ser idéntico al de las demás
superficies del producto.** Si la web bloquea a los cinco intentos y la API no,
la API se convierte en el camino fácil para probar credenciales contra las mismas
cuentas.

---

## 5. Autorización y alcance de datos

- **El alcance de datos se resuelve en un solo lugar por audiencia.** Un servicio
  o clase que responde "a qué registros accede este usuario". Ningún controlador
  arma esa condición por su cuenta.
  > Causa: si la regla de acceso está repartida, cambiar la forma de vincular
  > persona con registro obliga a tocar quince controladores y alguno se olvida.
- **Un identificador en la URL o el cuerpo es un filtro, nunca una
  autorización.** Se valida contra el alcance del usuario antes de usarlo.
- **Un recurso fuera del alcance responde 404, no 403.** Un 403 confirma que ese
  identificador existe.
- **Los nombres de permisos viven en constantes, en un solo archivo.**
  > Causa: los nombres estaban escritos como literales en dos archivos y uno
  > estaba mal. Un permiso inexistente no lanza error, devuelve `false`. El
  > síntoma fue un 403 para alguien que sí tenía el permiso, y la única forma de
  > detectarlo fue que un usuario lo reportara.
- **Introducir un permiso nuevo y condicionar con él un comportamiento existente
  son dos cambios distintos.** Si van juntos, todo el mundo pierde acceso hasta
  que alguien ejecute la siembra en cada inquilino. El permiso nuevo debe aceptar
  el anterior como equivalente hasta que esté sembrado.
- **Sembrar permisos nunca reasigna roles de permisos existentes.** En un entorno
  productivo alguien ya ajustó a mano quién puede qué; resincronizar pisa ese
  trabajo sin dejar rastro. Solo con una bandera explícita.
- **La respuesta de detalle incluye qué acciones puede ejecutar el usuario.** Es
  para la interfaz; el servidor revalida cada acción. Resolverlo en el servidor
  evita que cada cambio en el árbol de permisos obligue a desplegar el cliente.

---

## 6. Habilitación por cliente o plan

Cuando el producto se vende por módulos:

- **Un catálogo canónico en configuración**, versionado. Agregar algo ahí no lo
  habilita: solo lo hace habilitable.
- **Una sola fuente de verdad de la habilitación.** Si el producto ya tiene un
  sistema de características, la API lo consulta; no crea un segundo registro.
  > Causa: dos tableros de habilitación garantizan que en algún momento un módulo
  > quede encendido en uno y apagado en el otro. El síntoma es el peor posible:
  > el usuario ve el módulo en la web y la app le responde 403.
- **Un módulo fuera del catálogo nunca está habilitado.** Un nombre mal escrito
  en una ruta debe dar un 403 visible, no dejar pasar todo por no encontrar la
  clave.
- **Un endpoint que reporte la habilitación efectiva**, filtrada por audiencia,
  para que el cliente decida qué pantallas monta. Sin esto la aplicación termina
  con condicionales por nombre de cliente escritos a mano.
- **Un comando de diagnóstico que verifique el mapeo.** El punto débil de este
  diseño es que un nombre mal escrito no lanza error: la característica queda
  apagada en silencio.

---

## 7. Estructura del código

**El controlador hace tres cosas:** resolver identidad y alcance, armar un objeto
de entrada, delegar. Si tiene lógica de negocio, está mal ubicada.

**Capas obligatorias:**

| Capa               | Responsabilidad                               |
| ------------------ | --------------------------------------------- |
| Objeto de petición | Validar y normalizar la entrada               |
| Controlador        | Resolver alcance, delegar, serializar         |
| Objeto de datos    | Entrada de negocio, con identidad ya resuelta |
| Acción             | La operación. Sin conocer HTTP ni la sesión   |
| Recurso            | Contrato público de salida                    |

**La acción no recibe la petición ni la sesión.** Recibe un objeto con la
identidad ya resuelta.

> Causa: la creación de un registro tenía tres orígenes con formas distintas de
> establecer quién es el solicitante — un tercero que lo afirma y hay que
> verificarlo, y un usuario autenticado donde sale del token. La operación es la
> misma. Ese es el corte.

**Ninguna respuesta serializa un modelo del ORM.**

> Causa: los controladores devolvían el modelo con selección de columnas y campos
> ocultos, así que el nombre de la columna **era** el contrato. Un renombre en
> una migración rompía producción en silencio. Un recurso también permite exponer
> `channel` cuando la columna se llama `chanel`.

**Dos recursos para el mismo modelo no es duplicación.** Listado y detalle son
dos contratos y evolucionan por separado. Un listado de cincuenta registros con
el recurso completo son decenas de kilobytes que el cliente descarta al pintar la
fila.

**Nunca se expone un campo JSON crudo del sistema de origen.** Trae datos de
terceros relacionados, nadie garantiza su forma, y es una fuga esperando a
ocurrir.

**Toda operación que escriba en más de una tabla va en una transacción.**

> Causa: si fallaba la relación o el adjunto, quedaba un registro huérfano a
> medio crear.

**Los valores conocidos van en el código; la configuración solo agrega.**

> Causa: un mapeo que se leía únicamente de configuración devolvía `null` cuando
> la clave faltaba, y todo caía en "sin definir". Sin error, sin registro. Un
> endpoint que responde 200 con datos incorrectos es peor que uno que falla.

---

## 8. Validación

- **Ningún acceso directo a variables globales de petición.** Esquiva el
  middleware y no es verificable en pruebas.
- **Listas blancas para ordenamiento y filtros dinámicos.** Un valor libre del
  cliente termina concatenado en una consulta.
- **Tope máximo en el tamaño de página.** Sin él se puede pedir la tabla completa.
- **Los campos que forman un bloque se validan como bloque.**
  > Causa: cinco campos de identidad estaban declarados como opcionales y un `if`
  > dentro del controlador exigía los cinco a la vez. Enviando cuatro de cinco,
  > la verificación de identidad **se saltaba entera** y el registro se creaba
  > sin verificar a nadie. Van con exigencia mutua.
- **Los valores de catálogo se validan contra el catálogo, no contra una lista
  en el código.** Un catálogo administrable deja una lista fija desactualizada, y
  sin validación un valor mal escrito devuelve resultados vacíos sin decir por
  qué.
- **Un filtro múltiple acepta las tres formas:** valor único, separado por comas
  y arreglo. Exigir solo la tercera es una regla del servidor filtrándose a la
  URL: correcta para el validador, incómoda para todo el mundo.
- **Ningún campo con valor por omisión cuando la omisión es peligrosa.** Si la
  diferencia entre dos valores es "esto lo ve el cliente" o no, el campo es
  obligatorio.

---

## 9. Seguridad operativa

- **Los flujos de código de un solo uso:** código almacenado con función de
  resumen, comparación en tiempo constante, contador de intentos por desafío,
  marca de consumo, un registro por solicitud, e invalidación de los anteriores.
  > Causa: el flujo previo guardaba el código en claro, sin tope de intentos, con
  > una clave de registro que colisionaba entre usuarios sin teléfono, y con un
  > código maestro que autenticaba como cualquier cliente de cualquier inquilino.
- **Ningún código maestro, ni en desarrollo.** Si hace falta para probar, se
  genera uno real desde consola.
- **Los endpoints de identificación no revelan si un identificador existe.**
  Misma respuesta y mismo mensaje. En una API sin fricción de interfaz, un
  endpoint que distingue se automatiza en minutos como oráculo.
- **Límite por identificador y por origen en los flujos que envían mensajes.**
  Sin él se puede agotar el saldo del proveedor o usar el sistema como
  amplificador contra un número.
- **Los secretos que deben ser recuperables se cifran, no se resumen**, y el
  modelo los declara ocultos para que no terminen en un registro por un volcado
  distraído.
- **Todo webhook entrante verifica firma.** Sin ella, cualquiera que conozca la
  dirección puede inyectar eventos.
- **Idempotencia en las operaciones de creación de terceros.** Un reintento por
  tiempo de espera no debe crear dos registros.
- **Correlación de peticiones en cabecera y en la respuesta**, respetando la del
  cliente si la envía. Es lo que convierte "me falló el martes" en una línea de
  registro.
- **El middleware de correlación es global, no del grupo de rutas.** Un 404 de
  enrutamiento se lanza antes de que corra cualquier middleware de ruta, y es
  justo cuando más se necesita.

---

## 10. Auditoría

Toda acción que cambie el acceso de alguien o la configuración de un cliente deja
registro: quién, qué, cuándo, desde dónde. Es un registro que solo crece; nada lo
modifica ni lo borra.

> Causa: apagar un módulo deja sin servicio a los usuarios de una cuenta y rompe
> las integraciones de terceros en la siguiente petición. Sin registro, "desde el
> martes el sistema no crea registros" es una excavación; con registro, es una
> consulta.

Los cambios hechos por migraciones o comandos dejan el mismo tipo de registro,
con el ejecutor identificado. Un historial con saltos sin explicación no sirve.

---

## 11. Pruebas

**Mínimo obligatorio**, y no es el camino feliz:

1. Un usuario no accede a los datos de otro.
2. Un usuario no crea registros sobre recursos ajenos.
3. Un token de una audiencia no alcanza rutas de otra.
4. Un recurso deshabilitado responde con el código correcto.
5. Éxito y error de validación comparten formato.
6. Cada regla de seguridad de un flujo sensible: tope de intentos, expiración,
   reutilización, respuesta uniforme ante identificador inexistente.

Las funciones puras extraídas de la lógica de negocio se prueban de forma
aislada, sin HTTP. Si no se puede, están mal ubicadas.

---

## 12. Documentación

- **Especificación OpenAPI derivada del código**, no escrita a mano. Una
  especificación anotada manualmente se desincroniza en semanas.
- **Colección de cliente ejecutable** con las variables que hacen falta,
  captura automática de credenciales y comentarios sobre lo que no es obvio.
- **Guía para el integrador externo** con el esquema de autenticación, ejemplos
  en al menos dos lenguajes, la tabla de códigos de error con su causa probable,
  y un endpoint de diagnóstico que se firme igual que cualquier otro.
- **Un registro de decisiones de arquitectura.** Qué se decidió, qué se descartó
  y por qué. Es lo que evita que alguien "corrija" una decisión deliberada.
  > Causa: en este proyecto conviven dos reglas de visibilidad opuestas a
  > propósito — consulta sin restricción, indicadores por jerarquía. El riesgo
  > real es que alguien las unifique buscando consistencia.

---

## 13. Los endpoints pendientes se declaran

Una ruta declarada sin implementar responde `501 NOT_IMPLEMENTED` con su nombre
en el detalle. Así el árbol de rutas es navegable desde el primer día, la
especificación se genera completa, el equipo cliente ve el contrato antes de que
exista la lógica, y buscar el marcador en el código da el trabajo pendiente
exacto.

`501` y no `404`: el endpoint es parte del contrato, solo que aún no responde.
