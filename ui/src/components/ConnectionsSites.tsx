import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, ChevronRight, Clock, Globe, KeyRound, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { SITE_TERMS_NOTICE } from '../../../src/core/types.ts';
import { agentApi, refreshAgentStatus } from '../lib/agent.ts';
import { api } from '../lib/api.ts';
import { useApp, useTask } from '../lib/context.ts';
import { moment, monogram, plural, refreshedText, tone } from '../lib/format.ts';
import type { Schedules, SiteListResponse, SiteRemovalPreview, SiteRemovalResult, SiteView, SyncResult } from '../lib/types.ts';
import { ScheduleEditor } from './ScheduleEditor.tsx';
import { ActionRow, DisclosureRow, Row, Section, StatusRow } from './form.tsx';
import { Field, Switch } from './ui.tsx';

function siteStatusMeta(site: SiteView, data: SiteListResponse): { state: 'on' | 'off' | 'problem'; label: string; hint: string } {
  if (!data.browser.installed) {
    return {
      state: 'problem',
      label: 'Google Chrome isn’t installed',
      hint: 'Install Google Chrome on this computer to sign in and collect articles.',
    };
  }
  if (data.signingIn === site.id) {
    return {
      state: 'on',
      label: 'Sign-in window open in Chrome',
      hint: 'Sign in there yourself, then close the Chrome window when you are done.',
    };
  }
  if (data.collecting === site.id) {
    return {
      state: 'on',
      label: 'Collecting articles…',
      hint: 'Reading sections in the app’s Chrome profile, one page at a time.',
    };
  }
  if (site.state === 'challenge') {
    return {
      state: 'problem',
      label: 'Stopped at a challenge',
      hint: 'This site showed a challenge or turned the browser away. Scheduled collection paused until you collect again.',
    };
  }
  if (site.state === 'needs_sign_in') {
    return {
      state: 'problem',
      label: 'Needs sign-in',
      hint: 'The sign-in likely ended. Sign in again, then collect.',
    };
  }
  if (site.checkedAt) {
    return {
      state: 'on',
      label: 'Ready',
      hint: `Last checked ${moment(site.checkedAt)}`,
    };
  }
  return {
    state: 'off',
    label: 'Not checked yet',
    hint: 'Sign in and add a section, then press Collect now.',
  };
}

function SiteDetail({
  site,
  data,
  schedules,
  onBack,
  onReload,
  onReloadSchedules,
}: {
  site: SiteView;
  data: SiteListResponse;
  schedules: Schedules | null;
  onBack(): void;
  onReload(): Promise<void>;
  onReloadSchedules(): Promise<void>;
}) {
  const { announce, fail, loadSources, loadStatus, openSourceSettings, bumpEpoch } = useApp();
  const [sectionAddress, setSectionAddress] = useState('');
  const [sectionName, setSectionName] = useState('');
  const [editName, setEditName] = useState(site.name);
  const [editSignIn, setEditSignIn] = useState(site.signInUrl);
  const [editSearchUrl, setEditSearchUrl] = useState(site.searchUrl ?? '');
  const [preview, setPreview] = useState<SiteRemovalPreview | null>(null);
  const [addingSection, runAddSection] = useTask();
  const [signingIn, runSignIn] = useTask();
  const [collecting, runCollect] = useTask();
  const [updating, runUpdate] = useTask();
  const [removing, runRemove] = useTask();

  useEffect(() => {
    setEditName(site.name);
    setEditSignIn(site.signInUrl);
    setEditSearchUrl(site.searchUrl ?? '');
    setPreview(null);
  }, [site.id, site.name, site.signInUrl, site.searchUrl]);

  // Poll while the user has the sign-in window open so the view updates as soon as they close Chrome.
  useEffect(() => {
    if (data.signingIn !== site.id) return;
    const timer = window.setInterval(() => { void onReload(); }, 2_000);
    return () => window.clearInterval(timer);
  }, [data.signingIn, onReload, site.id]);

  const status = siteStatusMeta(site, data);
  const browserBusy = data.signingIn !== null || data.collecting !== null;
  const enabledSections = site.sections.filter(section => section.enabled);
  const siteSchedule = schedules?.sections.find(entry => entry.id === 'site') ?? null;

  const openSignIn = () => void runSignIn(async () => {
    await agentApi(`/sites/${encodeURIComponent(site.id)}/sign-in`, { method: 'POST', body: {} });
    await onReload();
    announce(`Opened ${site.name} in Chrome to sign in.`);
  });

  const collectNow = () => void runCollect(async () => {
    const result = await agentApi<{ site: SiteView; outcome: string; items: SyncResult[] }>(`/sites/${encodeURIComponent(site.id)}/collect`, { method: 'POST', body: {} });
    await Promise.all([onReload(), loadSources(), loadStatus()]);
    bumpEpoch();
    const inserted = result.items.reduce((sum, item) => sum + item.inserted, 0);
    const failed = result.items.find(item => item.status === 'error');
    if (failed) {
      fail(new Error(failed.error || `Collection stopped for ${site.name}.`));
      return;
    }
    announce(inserted ? `${site.name}: ${plural(inserted, 'new article')}.` : `${site.name}: no new articles.`);
  });

  const addSection = () => {
    const trimmed = sectionAddress.trim();
    if (!trimmed) return;
    void runAddSection(async () => {
      await agentApi(`/sites/${encodeURIComponent(site.id)}/sections`, {
        method: 'POST',
        body: { address: trimmed, ...(sectionName.trim() ? { name: sectionName.trim() } : {}) },
      });
      setSectionAddress('');
      setSectionName('');
      await Promise.all([onReload(), loadSources(), loadStatus()]);
      announce('Section added.');
    });
  };

  const toggleShared = (next: boolean) => void runUpdate(async () => {
    await agentApi(`/sites/${encodeURIComponent(site.id)}`, { method: 'PATCH', body: { shared: next } });
    await onReload();
    refreshAgentStatus();
    announce(next ? `${site.name} is now shared with the agent.` : `${site.name} is no longer shared with the agent.`);
  });

  const saveDetails = () => {
    const name = editName.trim();
    const signInAddress = editSignIn.trim();
    const searchUrl = editSearchUrl.trim() || null;
    if (!name || !signInAddress) return;
    void runUpdate(async () => {
      await agentApi(`/sites/${encodeURIComponent(site.id)}`, {
        method: 'PATCH',
        body: { name, signInAddress, searchUrl },
      });
      await onReload();
      announce('Site updated.');
    });
  };

  const loadRemoval = () => void runRemove(async () => {
    setPreview(await agentApi<SiteRemovalPreview>(`/sites/${encodeURIComponent(site.id)}/removal`));
  });

  const confirmRemove = () => {
    if (!preview) return;
    void runRemove(async () => {
      const result = await agentApi<SiteRemovalResult>(`/sites/${encodeURIComponent(site.id)}/remove`, {
        method: 'POST',
        body: { removes: preview.removes },
      });
      await Promise.all([onReload(), loadSources(), loadStatus()]);
      refreshAgentStatus();
      bumpEpoch();
      announce(result.signedOut
        ? `Removed ${site.name} and cleared its browser sign-in.`
        : `Removed ${site.name}. Open Chrome later to clear remaining cookies.`);
      onBack();
    });
  };

  return (
    <div className="settings-pane-column">
      <div className="actions">
        <button type="button" className="btn btn-small" onClick={onBack}><ArrowLeft size={13} />All sites</button>
      </div>

      <Section
        title={site.name}
        aside={site.host}
        footer="Signing in opens Google Chrome with a profile that belongs only to fn internet. 1Password’s Chrome extension or typing works there, and fn internet never sees your password or copies your main Chrome profile."
      >
        <StatusRow aligned state={status.state} hint={status.hint}>{status.label}</StatusRow>
        {data.firstRunNotice && <Row label="First run on macOS" hint={data.firstRunNotice} />}
        <ActionRow disabled={!data.browser.installed || browserBusy || signingIn} onClick={openSignIn}>
          {data.signingIn === site.id ? 'Sign-in window open…' : 'Sign in'}
        </ActionRow>
        <ActionRow disabled={!data.browser.installed || browserBusy || collecting || !enabledSections.length} onClick={collectNow}>
          {collecting || data.collecting === site.id ? 'Collecting…' : 'Collect now'}
        </ActionRow>
      </Section>

      <Section
        title="Sections"
        aside={site.sections.length ? plural(site.sections.length, 'section') : undefined}
        footer="Each section is a page on this site, such as a topic or front page, without a query string. Click any section to customize its schedule, folder, retention, or pause it."
      >
        {site.sections.map(section => (
          <Row
            key={section.id}
            label={section.name}
            hint={section.lastError ? <span className="error-text">{section.lastError}</span> : `${section.address} · ${plural(section.items, 'article')} · ${refreshedText(section.lastSyncedAt)}`}
          >
            <div className="actions">
              {!section.enabled && <span className="tag">Paused</span>}
              <button type="button" className="btn btn-small" onClick={() => openSourceSettings(section.id)}>
                Settings<ChevronRight size={13} />
              </button>
            </div>
          </Row>
        ))}
        <form className="form-sub" onSubmit={event => { event.preventDefault(); addSection(); }}>
          <Field id={`site-section-url-${site.id}`} label="Section address">
            <input
              id={`site-section-url-${site.id}`}
              value={sectionAddress}
              required
              maxLength={2048}
              autoComplete="off"
              spellCheck={false}
              placeholder={`https://${site.host}/section/sports`}
              onChange={event => setSectionAddress(event.currentTarget.value)}
            />
          </Field>
          <Field id={`site-section-name-${site.id}`} label="Name (optional)">
            <input
              id={`site-section-name-${site.id}`}
              value={sectionName}
              maxLength={200}
              autoComplete="off"
              placeholder="Sports"
              onChange={event => setSectionName(event.currentTarget.value)}
            />
          </Field>
          <div className="actions">
            <button type="submit" className="btn btn-primary" disabled={addingSection || !sectionAddress.trim()}>
              <Plus size={14} />{addingSection ? 'Adding…' : 'Add section'}
            </button>
          </div>
        </form>
      </Section>

      {schedules && siteSchedule && (
        <Section
          title="Refresh schedule"
          footer="Applies to all signed-in sites unless overridden on an individual section’s Settings page. Sites stopped at a challenge or needing sign-in wait until you sign in or collect again."
        >
          <ScheduleEditor
            id={`site-schedule-${site.id}`}
            icon={Clock}
            hours={siteSchedule.hours}
            inherited={schedules.default.hours}
            sameLabel="Same as default"
            canTurnOff
            nextAt={siteSchedule.nextAt}
            onSave={async hours => {
              await api('/schedules/sections/site', { method: 'PUT', body: { hours } });
              await onReloadSchedules();
              announce('Sites refresh schedule saved.');
            }}
          />
        </Section>
      )}

      <Section
        title="Agent"
        footer="Off by default. When on, articles collected from this site can be read by the on-board agent and sent to the AI provider running your chat (Anthropic, OpenAI, or xAI). Never shared with external MCP clients. Only this computer can change this setting."
      >
        <Switch
          label="Let the agent read this site"
          hint={site.shared ? 'The on-board agent can search and read collected articles from this site.' : 'Collected articles stay private to your reader and are hidden from the agent.'}
          checked={site.shared}
          disabled={updating}
          onChange={toggleShared}
        />
      </Section>

      <Section title="Details" footer={SITE_TERMS_NOTICE}>
        <Row
          label="Search address"
          hint={site.searchUrl ? site.searchUrl : 'Not set yet. Auto-discovered during collection when available, or paste a %s address below.'}
        />
        <DisclosureRow summary="Rename, search address, or sign-in address">
          <form className="form-sub" onSubmit={event => { event.preventDefault(); saveDetails(); }}>
            <Field id={`site-edit-name-${site.id}`} label="Name">
              <input id={`site-edit-name-${site.id}`} value={editName} required maxLength={200} onChange={event => setEditName(event.currentTarget.value)} />
            </Field>
            <Field id={`site-edit-signin-${site.id}`} label="Sign-in address">
              <input id={`site-edit-signin-${site.id}`} value={editSignIn} required maxLength={2048} spellCheck={false} onChange={event => setEditSignIn(event.currentTarget.value)} />
            </Field>
            <Field
              id={`site-edit-search-${site.id}`}
              label="Search address (optional)"
              hint={`Must be on https://${site.host} and include %s where the search words go. Leave blank to clear.`}
            >
              <input
                id={`site-edit-search-${site.id}`}
                value={editSearchUrl}
                maxLength={2048}
                spellCheck={false}
                placeholder={`https://${site.host}/search?query=%s`}
                onChange={event => setEditSearchUrl(event.currentTarget.value)}
              />
            </Field>
            <ActionRow submit disabled={updating}>{updating ? 'Saving…' : 'Save'}</ActionRow>
          </form>
        </DisclosureRow>
      </Section>

      <Section
        title="Remove site"
        footer="Removing a site removes its sections and non-saved articles, keeps saved items, and clears this site’s sign-in from the app’s Chrome profile."
      >
        {!preview ? (
          <ActionRow icon={Trash2} danger disabled={removing || browserBusy} onClick={loadRemoval}>
            Remove {site.name}…
          </ActionRow>
        ) : (
          <div className="form-sub">
            <p className="hint">
              Removes {plural(preview.sections, 'section')} and {plural(preview.removes, 'stored article')}.
              {preview.saved > 0 ? ` ${plural(preview.saved, 'saved article')} stay in Saved.` : ''}
              {preview.backupFirst ? ' A backup of the library is made first.' : ''}
              {' '}Also clears this site’s sign-in from the app’s Chrome profile.
            </p>
            <div className="actions">
              <button type="button" className="btn" disabled={removing} onClick={() => setPreview(null)}>Cancel</button>
              <button type="button" className="btn is-danger" disabled={removing} onClick={confirmRemove}>
                {removing ? 'Removing…' : `Remove ${site.name}`}
              </button>
            </div>
          </div>
        )}
      </Section>
    </div>
  );
}

/**
 * Connections -> Sites pane: add subscription websites you sign in to, open Chrome to sign in, manage sections,
 * configure refresh hours, toggle per-site agent sharing (off by default), and remove sites with profile sign-out.
 */
export function ConnectionsSites({ onChanged }: { onChanged(): Promise<void> }) {
  const { announce, fail, loadSources, loadStatus, server } = useApp();
  const [data, setData] = useState<SiteListResponse | null>(null);
  const [schedules, setSchedules] = useState<Schedules | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [address, setAddress] = useState('');
  const [name, setName] = useState('');
  const [signInAddress, setSignInAddress] = useState('');
  const [termsRead, setTermsRead] = useState(false);
  const [adding, runAdd] = useTask();

  const loadSites = useCallback(async () => {
    if (server.state !== 'running') return;
    try {
      setData(await agentApi<SiteListResponse>('/sites'));
    } catch (error) {
      fail(error);
    }
  }, [fail, server.state]);

  const loadSchedules = useCallback(async () => {
    if (server.state !== 'running') return;
    try {
      setSchedules(await api<Schedules>('/schedules'));
    } catch { /* Non-fatal if schedules fail to load. */ }
  }, [server.state]);

  useEffect(() => {
    void loadSites();
    void loadSchedules();
    const onFocus = () => { void loadSites(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [loadSchedules, loadSites]);

  const selected = selectedId ? data?.items.find(item => item.id === selectedId) ?? null : null;

  if (!data) {
    return (
      <div className="settings-pane-column">
        <p className="hint">Loading signed-in sites…</p>
      </div>
    );
  }

  if (selected) {
    return (
      <SiteDetail
        site={selected}
        data={data}
        schedules={schedules}
        onBack={() => setSelectedId(null)}
        onReload={async () => { await Promise.all([loadSites(), onChanged()]); }}
        onReloadSchedules={loadSchedules}
      />
    );
  }

  const addSite = () => {
    const trimmed = address.trim();
    if (!trimmed || !termsRead) return;
    void runAdd(async () => {
      const created = await agentApi<SiteView>('/sites', {
        method: 'POST',
        body: {
          address: trimmed,
          ...(name.trim() ? { name: name.trim() } : {}),
          ...(signInAddress.trim() ? { signInAddress: signInAddress.trim() } : {}),
          termsRead: true,
        },
      });
      setAddress('');
      setName('');
      setSignInAddress('');
      setTermsRead(false);
      await Promise.all([loadSites(), loadSources(), loadStatus(), onChanged()]);
      setSelectedId(created.id);
      announce(`${created.name} added.`);
    });
  };

  const siteSchedule = schedules?.sections.find(entry => entry.id === 'site') ?? null;

  return (
    <div className="settings-pane-column">
      {!data.browser.installed && (
        <Section>
          <StatusRow
            aligned
            state="problem"
            hint="Install Google Chrome on this computer to collect sites you sign in to. fn internet uses the Chrome you have and never downloads a browser."
          >
            Google Chrome isn’t installed
          </StatusRow>
        </Section>
      )}

      {data.items.length > 0 && (
        <Section title="Your sites" aside={plural(data.items.length, 'site')}>
          <ul className="dir-grid connections-grid">
            {data.items.map(site => {
              const status = siteStatusMeta(site, data);
              const details = [
                status.label,
                plural(site.sections.length, 'section'),
                site.shared ? 'Agent on' : 'Agent off',
              ].join(' · ');
              return (
                <li key={site.id}>
                  <button type="button" className="dir-row dir-link" onClick={() => setSelectedId(site.id)}>
                    <span className={`tile tile-letters tone-${tone(site.name)}`} aria-hidden="true">{monogram(site.name)}</span>
                    <div className="dir-copy">
                      <strong>{site.name}</strong>
                      <span className={status.state === 'problem' ? 'error-text' : undefined}>{details}</span>
                    </div>
                    <div className="dir-trailing">
                      {data.collecting === site.id && <RefreshCw size={14} className="spinning" aria-hidden="true" />}
                      <ChevronRight size={15} aria-hidden="true" />
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        </Section>
      )}

      <Section
        title="Add a site"
        footer="Agent sharing starts off by default. You can turn it on per site after adding it. Email, account, and banking sites are refused."
      >
        <form className="form-sub connections-add-form" onSubmit={event => { event.preventDefault(); addSite(); }}>
          <Field id="site-add-address" label="Site address">
            <input
              id="site-add-address"
              value={address}
              required
              maxLength={2048}
              autoComplete="off"
              spellCheck={false}
              placeholder="https://www.nytimes.com"
              onChange={event => setAddress(event.currentTarget.value)}
            />
          </Field>
          <Field id="site-add-name" label="Name (optional)">
            <input
              id="site-add-name"
              value={name}
              maxLength={200}
              autoComplete="off"
              placeholder="The New York Times"
              onChange={event => setName(event.currentTarget.value)}
            />
          </Field>
          <DisclosureRow summary="Different sign-in address (optional)">
            <Field id="site-add-signin" label="Sign-in address" hint="If sign-in lives on another host, such as myaccount.example.com.">
              <input
                id="site-add-signin"
                value={signInAddress}
                maxLength={2048}
                autoComplete="off"
                spellCheck={false}
                placeholder="https://myaccount.nytimes.com/auth/login"
                onChange={event => setSignInAddress(event.currentTarget.value)}
              />
            </Field>
          </DisclosureRow>
          <p className="hint">{SITE_TERMS_NOTICE}</p>
          <Row label="I have read this and will follow this site’s terms" htmlFor="site-add-terms" icon={KeyRound}>
            <input
              id="site-add-terms"
              type="checkbox"
              checked={termsRead}
              onChange={event => setTermsRead(event.currentTarget.checked)}
            />
          </Row>
          <div className="actions">
            <button type="submit" className="btn btn-primary" disabled={adding || !address.trim() || !termsRead}>
              <Plus size={14} />{adding ? 'Adding…' : 'Add site'}
            </button>
          </div>
        </form>
      </Section>

      {data.items.length > 0 && schedules && siteSchedule && (
        <Section
          title="Refresh schedule"
          footer="Default schedule for signed-in sites. Individual sections can set their own hours in Settings."
        >
          <ScheduleEditor
            id="sites-section-schedule"
            icon={Clock}
            hours={siteSchedule.hours}
            inherited={schedules.default.hours}
            sameLabel="Same as default"
            canTurnOff
            nextAt={siteSchedule.nextAt}
            onSave={async hours => {
              await api('/schedules/sections/site', { method: 'PUT', body: { hours } });
              await loadSchedules();
              announce('Sites refresh schedule saved.');
            }}
          />
        </Section>
      )}

      {data.firstRunNotice && (
        <Section title="About the browser profile">
          <Row icon={Globe} label="Encrypted cookies" hint={data.firstRunNotice} />
        </Section>
      )}
    </div>
  );
}
