/** What a visitor sees for a storefront or a product that is not online: the same page, so it does not tell which. */
export default function StorefrontNotFound() {
  return (
    <main className="home">
      <section className="home__card" aria-labelledby="store-not-found">
        <h1 id="store-not-found" className="home__title">
          No encontramos esta tienda o producto
        </h1>
        <p className="home__lead">Revisa la dirección. Si el negocio apagó su tienda en línea, todavía puedes visitarlo.</p>
      </section>
    </main>
  );
}
