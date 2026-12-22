This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Sincronización programada

En Vercel, `vercel.json` invoca `/api/cron/sync-orders` cada 10 minutos.
La función requiere `CRON_SECRET` en el entorno de producción. Vercel envía
ese valor como token Bearer. Sin el secreto, la ruta responde 503.
Los intervalos de 10 minutos requieren Vercel Pro o Enterprise.

La tarea revisa pedidos pagados y sin preparar de Correo Argentino. Importa
únicamente los que tienen dirección y sucursales verificadas, desde
`AUTO_SYNC_START_AT` o, por defecto, desde el inicio de esta implementación.
Los anteriores quedan para revisión manual. Se omiten pedidos con importación,
identificador de envío o reserva existente. Una reserva persiste ante errores
o resultados inciertos para evitar duplicados. Revisar el envío en MiCorreo
antes de eliminar una reserva manualmente. El webhook comparte la reserva.

`AUTO_SYNC_ENABLED=false` pausa las importaciones. Cada ejecución intenta
hasta 10 pedidos. Los recuentos y las excepciones se consultan en los logs de
la función. Una respuesta con `truncated: true` indica que queda trabajo.

La API documentada de MiCorreo permite cotizar e importar. El pago, la
descarga de PDF pagados y los comentarios con archivos en la cronología de
Shopify requieren el portal y siguen siendo manuales. La tarea no realiza
pagos, no regenera envíos y no prepara ni notifica pedidos.

Para pruebas locales, ejecutar `npm test` y `npx tsc --noEmit`.

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
