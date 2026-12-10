import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { publicEnv } from "@/lib/env/public";
import { COOKIE_NAME, parseAndVerifyToken } from "@/lib/auth/impersonation";

const AREAS: { prefix: string; login: string; publicPaths: string[] }[] = [
  {
    prefix: "/portal",
    login: "/portal/login",
    publicPaths: [
      "/portal/login",
      "/portal/signup",
      "/portal/reset-password",
      // 초대·비밀번호 재설정 이메일 링크는 URL 프래그먼트/쿼리에 토큰을 담아오는데,
      // 이걸 세션으로 바꾸는 처리는 브라우저의 Supabase 클라이언트가 페이지 로드 후에야
      // 수행한다. 즉 이 경로로 처음 들어오는 요청 시점에는 proxy가 아직 쿠키에서
      // 세션을 못 찾는 게 정상이므로, 로그인 화면으로 되돌리지 않고 통과시켜야 한다.
      "/portal/invite/accept",
    ],
  },
  {
    prefix: "/admin",
    login: "/admin/login",
    // /portal 쪽과 같은 이유(위 주석 참고) — 직원 초대 이메일 링크도 URL
    // 프래그먼트의 토큰을 브라우저에서 세션으로 바꾸는 처리가 페이지 로드 후에
    // 일어나므로, 최초 요청 시점에는 통과시켜야 한다.
    publicPaths: [
      "/admin/login",
      "/admin/invite/accept",
      "/admin/forgot-password",
      "/admin/reset-password"
    ],
  },
  {
    prefix: "/retailer",
    login: "/retailer/login",
    publicPaths: [
      "/retailer/login",
      "/retailer/signup",
      "/retailer/forgot-password",
      "/retailer/reset-password",
      "/retailer/invite",
      "/retailer/invite/accept",
    ],
  },
];

/**
 * 루트 proxy.ts에서 호출되는 세션 갱신 로직.
 * Supabase 공식 Next.js SSR 가이드(2026년 기준, Next.js 16의 proxy.ts 컨벤션 반영)를
 * 그대로 따른다 — 특히 아래 두 가지를 절대 건드리지 말 것:
 *   1. createServerClient와 getClaims() 사이에 다른 코드를 넣지 않는다.
 *   2. 반환하는 supabaseResponse의 쿠키를 그대로 유지한다.
 * 둘 중 하나라도 어기면 사용자가 무작위로 로그아웃되는, 디버깅하기 매우 어려운
 * 버그가 생긴다 (Supabase 공식 문서의 경고를 그대로 옮김).
 *
 * 여기서는 "로그인한 사람인가"만 빠르게 확인한다(getClaims()는 로컬에서 JWT
 * 서명만 검증하므로 데이터베이스 조회가 없어 모든 요청에서 실행해도 가볍다).
 * portal 계정이 /admin에 들어오는 것처럼 "올바른 area인가"에 대한 최종 판단은
 * 항상 lib/auth/dal.ts가 각 화면에서 담당한다 — proxy는 1차 방어선일 뿐이다.
 */
export async function updateSession(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  const host = request.headers.get("host") || "";

  // KSN-BM-EMAIL-004: Public Marketing PDF resources bypass auth/session checks completely
  if (pathname.startsWith("/resources/")) {
    return NextResponse.next();
  }

  request.headers.set("x-url", pathname);
  let supabaseResponse = NextResponse.next({
    request: {
      headers: request.headers,
    },
  });

  function createRedirectWithCookies(redirectUrl: URL) {
    const redirectResponse = NextResponse.redirect(redirectUrl);
    supabaseResponse.cookies.getAll().forEach((cookie) => {
      redirectResponse.cookies.set(cookie.name, cookie.value, {
        path: cookie.path || "/",
        sameSite: (cookie.sameSite as any) || "lax",
        secure: cookie.secure ?? process.env.NODE_ENV === "production",
        httpOnly: cookie.httpOnly ?? true,
        maxAge: cookie.maxAge,
        expires: cookie.expires,
      });
    });
    return redirectResponse;
  }

  function createRewriteWithCookies(rewriteUrl: URL) {
    // Ensure request headers forward synchronized cookies to downstream Server Components
    const serializedCookies = request.cookies
      .getAll()
      .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
      .join("; ");
    if (serializedCookies) {
      request.headers.set("cookie", serializedCookies);
    }
    const rewriteResponse = NextResponse.rewrite(rewriteUrl, {
      request: {
        headers: request.headers,
      },
    });
    supabaseResponse.cookies.getAll().forEach((cookie) => {
      rewriteResponse.cookies.set(cookie.name, cookie.value, {
        path: cookie.path || "/",
        sameSite: (cookie.sameSite as any) || "lax",
        secure: cookie.secure ?? process.env.NODE_ENV === "production",
        httpOnly: cookie.httpOnly ?? true,
        maxAge: cookie.maxAge,
        expires: cookie.expires,
      });
    });
    return rewriteResponse;
  }

  // 1. 도메인별 접속 경로 자동 분기 및 보안 영역 제한
  if (host.includes("admin.kselectnetwork.com")) {
    if (pathname.startsWith("/portal") || pathname.startsWith("/retailer")) {
      const url = request.nextUrl.clone();
      url.pathname = "/admin/login";
      return createRedirectWithCookies(url);
    }
    if (pathname === "/") {
      const url = request.nextUrl.clone();
      url.pathname = "/admin/login";
      return createRedirectWithCookies(url);
    }
  } else if (host.includes("portal.kselectnetwork.com")) {
    if (
      pathname.startsWith("/retailer") ||
      pathname === "/check" ||
      pathname.startsWith("/check/") ||
      pathname === "/training" ||
      pathname.startsWith("/training/")
    ) {
      const cleanPath = pathname.startsWith("/retailer")
        ? (pathname === "/retailer" ? "/" : pathname.replace(/^\/retailer/, ""))
        : pathname;
      const targetUrl = new URL(`https://portal.kselecthub.com${cleanPath}${request.nextUrl.search}`);
      return createRedirectWithCookies(targetUrl);
    }
    if (pathname.startsWith("/admin")) {
      const url = request.nextUrl.clone();
      url.pathname = "/portal/login";
      return createRedirectWithCookies(url);
    }
    if (pathname === "/") {
      const url = request.nextUrl.clone();
      url.pathname = "/portal/login";
      return createRedirectWithCookies(url);
    }
  }

  let prefix = "";
  if (host.includes("admin.kselectnetwork.com") || pathname.startsWith("/admin")) {
    prefix = "admin-";
  } else if (host.includes("portal.kselectnetwork.com") || pathname.startsWith("/portal")) {
    prefix = "portal-";
  } else if (host.includes("portal.kselecthub.com") || pathname.startsWith("/retailer")) {
    prefix = "retailer-";
  }

  if (!prefix) {
    const allCookies = request.cookies.getAll();
    if (allCookies.some((c) => c.name.startsWith("portal-sb-"))) {
      prefix = "portal-";
    } else if (allCookies.some((c) => c.name.startsWith("admin-sb-"))) {
      prefix = "admin-";
    } else if (allCookies.some((c) => c.name.startsWith("retailer-sb-"))) {
      prefix = "retailer-";
    }
  }

  const supabase = createServerClient(
    publicEnv.NEXT_PUBLIC_SUPABASE_URL,
    publicEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      cookies: {
        getAll() {
          const allCookies = request.cookies.getAll();
          if (!prefix) return allCookies;

          const hasPrefixed = allCookies.some((c) => c.name.startsWith(`${prefix}sb-`));

          return allCookies
            .filter((cookie) => {
              if (cookie.name.startsWith("sb-") && hasPrefixed) return false;
              if (cookie.name.startsWith("admin-sb-") && prefix !== "admin-") return false;
              if (cookie.name.startsWith("portal-sb-") && prefix !== "portal-") return false;
              if (cookie.name.startsWith("retailer-sb-") && prefix !== "retailer-") return false;
              return true;
            })
            .map((cookie) => {
              if (cookie.name.startsWith(prefix)) {
                return {
                  name: cookie.name.substring(prefix.length),
                  value: cookie.value,
                };
              }
              return cookie;
            });
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => {
            const mappedName = prefix && name.startsWith("sb-") ? `${prefix}${name}` : name;
            request.cookies.set(mappedName, value);
          });
          const serializedCookies = request.cookies
            .getAll()
            .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
            .join("; ");
          if (serializedCookies) {
            request.headers.set("cookie", serializedCookies);
          }
          supabaseResponse = NextResponse.next({
            request: {
              headers: request.headers,
            },
          });
          cookiesToSet.forEach(({ name, value, options }) => {
            const mappedName = prefix && name.startsWith("sb-") ? `${prefix}${name}` : name;
            supabaseResponse.cookies.set(mappedName, value, {
              ...options,
              path: options?.path || "/",
              sameSite: options?.sameSite || "lax",
              secure: process.env.NODE_ENV === "production",
            });
          });
        },
      },
    }
  );

  // createServerClient와 getUser() 사이에는 다른 코드를 두지 않는다 (위 주석 참고).
  // getUser()를 호출해야 만료된 session이 refresh token을 이용하여 쿠키(setAll)에 의해 자동 갱신됩니다.
  let {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  // Retry once on transient network or fetch failures
  if (userError && (userError.message?.includes("fetch failed") || (userError as any).status >= 500)) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    const retry = await supabase.auth.getUser();
    if (retry.data?.user) {
      user = retry.data.user;
      userError = null;
    }
  }

  if (userError && !userError.message.includes("Auth session missing!")) {
    console.warn(`[Auth Security Audit] [${new Date().toISOString()}] proxy updateSession getUser warning for ${pathname}:`, userError.message);
  }

  const allReqCookies = request.cookies.getAll();
  const hasAuthCookie = allReqCookies.some(c => c.name.includes("auth-token") || (prefix && c.name.startsWith(`${prefix}sb-`)));
  // If a transient network glitch occurred but auth cookies exist, do not reject at proxy level; allow DAL to verify
  const isNetworkErrorWithCookies = !user && userError && (userError.message?.includes("fetch failed") || (userError as any).status >= 500) && hasAuthCookie;
  const isAuthenticated = Boolean(user) || Boolean(isNetworkErrorWithCookies);

  // Impersonation session check & stale cookie cleanup
  const impersonationCookie = request.cookies.get(COOKIE_NAME)?.value;
  const isImpersonatingActive = Boolean(impersonationCookie && parseAndVerifyToken(impersonationCookie));
  if (impersonationCookie && !isImpersonatingActive) {
    try {
      supabaseResponse.cookies.delete(COOKIE_NAME);
    } catch (e) {}
  }
  const isUserOrImpersonated = isAuthenticated || isImpersonatingActive;

  // 2. Retailer Portal (portal.kselecthub.com) Clean URL Routing & Host Isolation
  if (host.includes("portal.kselecthub.com")) {
    // A. Block access to admin or brand portal paths
    if (pathname.startsWith("/admin") || pathname.startsWith("/portal")) {
      const url = request.nextUrl.clone();
      url.pathname = "/login";
      return createRedirectWithCookies(url);
    }

    // B. Direct access with /retailer prefix -> redirect to clean public URL ONLY for full page browser GET requests
    if (pathname.startsWith("/retailer")) {
      const isRsc =
        request.headers.get("rsc") === "1" ||
        request.headers.has("next-router-state-tree") ||
        request.nextUrl.searchParams.has("_rsc") ||
        pathname.includes(".rsc");

      const isDataOrPrefetch =
        request.headers.get("next-router-prefetch") === "1" ||
        request.headers.get("purpose") === "prefetch" ||
        request.headers.get("x-nextjs-data") === "1" ||
        request.method !== "GET" ||
        isRsc;

      if (!isDataOrPrefetch && request.headers.get("accept")?.includes("text/html")) {
        const cleanPath = pathname === "/retailer" ? "/" : pathname.replace(/^\/retailer/, "");
        const url = request.nextUrl.clone();
        url.pathname = cleanPath;
        return createRedirectWithCookies(url);
      }
    }

    // C. API routes, manifest, and static asset files pass through without rewrite
    if (
      pathname.startsWith("/api") ||
      pathname === "/manifest.webmanifest" ||
      pathname.includes(".")
    ) {
      return supabaseResponse;
    }

    // D. Public retailer paths
    const isPublicRetailerPath = [
      "/login",
      "/signup",
      "/forgot-password",
      "/reset-password",
      "/invite",
      "/invite/accept",
    ].some((p) => pathname === p || pathname.startsWith(`${p}/`));

    // E. Unauthenticated access to protected route -> redirect to /login
    if (!isUserOrImpersonated && !isPublicRetailerPath) {
      console.warn(`[Auth Security Audit] [${new Date().toISOString()}] Proxy updateSession redirected unauthenticated retailer request from ${pathname} to /login`);
      const url = request.nextUrl.clone();
      url.pathname = "/login";
      return createRedirectWithCookies(url);
    }

    // F. Authenticated user or public path -> internally rewrite clean public URL to /retailer/*
    const internalPath = pathname.startsWith("/retailer")
      ? pathname
      : `/retailer${pathname === "/" ? "" : pathname}`;
    const internalUrl = request.nextUrl.clone();
    internalUrl.pathname = internalPath;
    return createRewriteWithCookies(internalUrl);
  }

  // 3. General Area Routing for other domains (Admin / Brand Portal / Localhost)
  const area = AREAS.find(({ prefix }) =>
    request.nextUrl.pathname.startsWith(prefix)
  );

  const isPublicPath = area?.publicPaths.some((path) =>
    request.nextUrl.pathname.startsWith(path)
  );

  if (area && !isUserOrImpersonated && !isPublicPath) {
    console.warn(`[Auth Security Audit] [${new Date().toISOString()}] Proxy updateSession redirected unauthenticated request from ${pathname} to ${area.login}`);
    const url = request.nextUrl.clone();
    url.pathname = area.login;
    return createRedirectWithCookies(url);
  }

  // supabaseResponse를 그대로 반환한다 — 새 응답 객체를 만들어야 한다면 쿠키를
  // 반드시 옮겨 담아야 한다 (Supabase 공식 문서 경고).
  return supabaseResponse;
}
