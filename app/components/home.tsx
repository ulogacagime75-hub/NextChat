"use client";

require("../polyfill");

import { useEffect, useRef, useState } from "react";
import { useMobileViewport } from "./use-mobile-screen";
import styles from "./home.module.scss";

import BotIcon from "../icons/nextchat-bot.svg";
import LoadingIcon from "../icons/three-dots.svg";

import { getCSSVar, useMobileScreen } from "../utils";

import dynamic from "next/dynamic";
import { Path, SlotID } from "../constant";
import { ErrorBoundary, Recovery } from "./error";
import {RouteMonitor} from "../account/trace-panel";

import { getISOLang, getLang } from "../locales";

import {
  HashRouter as Router,
  Route,
  Routes,
  useLocation,
} from "react-router-dom";
import { CloudProvider } from "../account/cloud-controls";
import { SideBar } from "./sidebar";
import { useResumeChat } from "./use-resume-chat";
import { useAppConfig } from "../store/config";
import { AuthPage } from "./auth";
import { getClientConfig } from "../config/client";
import { useAccessStore, useChatStore } from "../store";
import clsx from "clsx";

export function Loading(props: { noLogo?: boolean }) {
  return (
    <div className={clsx("no-dark", styles["loading-content"])}>
      {!props.noLogo && <BotIcon />}
      <LoadingIcon />
    </div>
  );
}

const Artifacts = dynamic(async () => (await import("./artifacts")).Artifacts, {
  loading: () => <Loading noLogo />,
});

const Settings = dynamic(async () => (await import("./settings")).Settings, {
  loading: () => <Loading noLogo />,
});

const Chat = dynamic(async () => (await import("./chat")).Chat, {
  loading: () => <Loading noLogo />,
});

const NewChat = dynamic(async () => (await import("./new-chat")).NewChat, {
  loading: () => <Loading noLogo />,
});

const MaskPage = dynamic(async () => (await import("./mask")).MaskPage, {
  loading: () => <Loading noLogo />,
});

const PluginPage = dynamic(async () => (await import("./plugin")).PluginPage, {
  loading: () => <Loading noLogo />,
});

const SearchChat = dynamic(
  async () => (await import("./search-chat")).SearchChatPage,
  {
    loading: () => <Loading noLogo />,
  },
);

const Sd = dynamic(async () => (await import("./sd")).Sd, {
  loading: () => <Loading noLogo />,
});

const McpMarketPage = dynamic(
  async () => (await import("./mcp-market")).McpMarketPage,
  {
    loading: () => <Loading noLogo />,
  },
);

export function useSwitchTheme() {
  const config = useAppConfig();

  useEffect(() => {
    document.body.classList.remove("light");
    document.body.classList.remove("dark");

    if (config.theme === "dark") {
      document.body.classList.add("dark");
    } else if (config.theme === "light") {
      document.body.classList.add("light");
    }

    const metaDescriptionDark = document.querySelector(
      'meta[name="theme-color"][media*="dark"]',
    );
    const metaDescriptionLight = document.querySelector(
      'meta[name="theme-color"][media*="light"]',
    );

    if (config.theme === "auto") {
      metaDescriptionDark?.setAttribute("content", "#151515");
      metaDescriptionLight?.setAttribute("content", "#fafafa");
    } else {
      const themeColor = getCSSVar("--theme-color");
      metaDescriptionDark?.setAttribute("content", themeColor);
      metaDescriptionLight?.setAttribute("content", themeColor);
    }
  }, [config.theme]);
}

function useHtmlLang() {
  useEffect(() => {
    const lang = getISOLang();
    const htmlLang = document.documentElement.lang;

    if (lang !== htmlLang) {
      document.documentElement.lang = lang;
    }
  }, []);
}

function ChatLoading() {
  const [delayed, setDelayed] = useState(false);
  useEffect(() => {
    // Storage errors are handled by the account gate. A blocked database open
    // may never reject, so leave a recovery path without overwriting data.
    const timer = setTimeout(() => setDelayed(true), 20000);
    return () => clearTimeout(timer);
  }, []);
  return delayed ? <Recovery /> : <Loading />;
}

export function WindowContent(props: { children: React.ReactNode; inert?: boolean }) {
  return (
    <div className={styles["window-content"]} id={SlotID.AppBody} inert={props.inert}>
      {props?.children}
    </div>
  );
}

function Screen() {
  useResumeChat();
  const config = useAppConfig();
  const location = useLocation();
  const isArtifact = location.pathname.includes(Path.Artifacts);
  const isHome = location.pathname === Path.Home;
  const isAuth = location.pathname === Path.Auth;
  const isSd = location.pathname === Path.Sd;
  const isSdNew = location.pathname === Path.SdNew;

  const isMobileScreen = useMobileScreen();
  const container = useRef<HTMLDivElement>(null);
  useMobileViewport(container, isMobileScreen && !isArtifact);
  const shouldTightBorder =
    getClientConfig()?.isApp || (config.tightBorder && !isMobileScreen);

  if (isArtifact) {
    return (
      <Routes>
        <Route path="/artifacts/:id" element={<Artifacts />} />
        <Route path="*" element={<Recovery />} />
      </Routes>
    );
  }
  const renderContent = () => {
    if (isAuth) return <AuthPage />;
    if (isSd) return <Sd />;
    if (isSdNew) return <Sd />;
    return (
      <>
        <SideBar
          className={clsx({
            [styles["sidebar-show"]]: isHome,
          })}
        />
        <WindowContent inert={isMobileScreen && isHome}>
          <RouteMonitor page={isHome?"list":location.pathname===Path.Chat?"chat":"other"}/>
          <ErrorBoundary key={isHome||location.pathname===Path.Chat?"reader":location.pathname}>
          <Routes>
            <Route path={Path.Home} element={<Chat />} />
            <Route path={Path.NewChat} element={<NewChat />} />
            <Route path={Path.Masks} element={<MaskPage />} />
            <Route path={Path.Plugins} element={<PluginPage />} />
            <Route path={Path.SearchChat} element={<SearchChat />} />
            <Route path={Path.Chat} element={<Chat />} />
            <Route path={Path.Settings} element={<Settings />} />
            <Route path={Path.McpMarket} element={<McpMarketPage />} />
            <Route path="*" element={<Recovery />} />
          </Routes>
          </ErrorBoundary>
        </WindowContent>
      </>
    );
  };

  return (
    <div
      ref={container}
      data-nc-layout={isMobileScreen ? "single" : "split"}
      className={clsx(styles.container, {
        [styles["tight-container"]]: shouldTightBorder,
        [styles["rtl-screen"]]: getLang() === "ar",
      })}
    >
      {renderContent()}
    </div>
  );
}

export function Home() {
  useSwitchTheme();
  useHtmlLang();

  useEffect(() => {
    useAccessStore.getState().fetch();
  }, []);

  const hydrated = useChatStore((state) => state._hasHydrated);
  if (!hydrated) return <ChatLoading />;

  return (
    <ErrorBoundary>
      <Router>
        <CloudProvider>
          <Screen />
        </CloudProvider>
      </Router>
    </ErrorBoundary>
  );
}
