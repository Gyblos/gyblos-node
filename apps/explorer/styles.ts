const STYLESHEET = /^\/_next\/static\/.+\.css$/;

interface Assets {
  ASSETS: { fetch(input: URL): Promise<Response> };
}
type Handler<Bindings, Context> = (
  request: Request,
  bindings: Bindings,
  context: Context,
) => Promise<Response>;

export function withStyles<Bindings extends Assets, Context>(
  app: Handler<Bindings, Context>,
  stylesheet: string,
): Handler<Bindings, Context> {
  return async (request, bindings, context) => {
    const url = new URL(request.url);
    if (STYLESHEET.test(url.pathname)) {
      const own = await bindings.ASSETS.fetch(new URL(stylesheet, url));
      if (own.ok) {
        const answer = new Response(own.body, own);
        answer.headers.set('cache-control', 'no-store');
        return answer;
      }
    }
    return app(request, bindings, context);
  };
}
