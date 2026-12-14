import { Component, inject, signal, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DatePipe } from '@angular/common';
import { ApiService, Registration, Settings, Stats } from '../core/api.service';

@Component({
  selector: 'app-admin-dashboard',
  imports: [FormsModule, DatePipe],
  template: `
    <div class="container wrap">
      <h2>Admin dashboard</h2>

      @if (stats(); as s) {
        <div class="stats">
          <div class="card"><span>Players registered</span><strong>{{ s.players }}</strong></div>
          <div class="card"><span>Teams registered</span><strong>{{ s.teams }}</strong></div>
          <div class="card"><span>Collected</span><strong>₹{{ s.collectedInr }}</strong></div>
          <div class="card"><span>Pending / failed</span><strong>{{ s.pending }} / {{ s.failed }}</strong></div>
        </div>
      }

      @if (settings(); as st) {
        <details class="card settings">
          <summary>Fees and registration</summary>
          <div class="grid2" style="margin-top:12px">
            <div class="field"><label for="pf">Player fee (₹)</label><input id="pf" type="number" min="1" [(ngModel)]="st.playerFee" /></div>
            <div class="field"><label for="tf">Team fee (₹)</label><input id="tf" type="number" min="1" [(ngModel)]="st.teamFee" /></div>
          </div>
          <label class="check"><input type="checkbox" [(ngModel)]="st.registrationOpen" /> Registrations open</label>
          <button class="btn dark" type="button" (click)="save()">Save</button>
          @if (msg()) { <span class="saved" role="status">{{ msg() }}</span> }
        </details>
      }

      <div class="toolbar">
        <input type="search" placeholder="Search name, email, phone" [(ngModel)]="q" (ngModelChange)="load()" aria-label="Search registrations" />
        <select [(ngModel)]="type" (ngModelChange)="load()" aria-label="Filter by type">
          <option value="">All types</option><option value="player">Players</option><option value="team">Teams</option>
        </select>
        <select [(ngModel)]="status" (ngModelChange)="load()" aria-label="Filter by status">
          <option value="">All statuses</option><option value="paid">Paid</option><option value="created">Pending</option><option value="failed">Failed</option>
        </select>
        <button class="btn secondary" type="button" (click)="download()">Export paid (CSV)</button>
      </div>

      <div class="tablewrap card">
        <table>
          <thead><tr><th>#</th><th>Type</th><th>Name</th><th>Contact</th><th>Details</th><th>Amount</th><th>Status</th><th>Date</th></tr></thead>
          <tbody>
            @for (r of rows(); track r.id) {
              <tr>
                <td>{{ r.id }}</td>
                <td>{{ r.type }}</td>
                <td>{{ r.name }}</td>
                <td>{{ r.phone }}<br /><small>{{ r.email }}</small></td>
                <td><small>{{ summary(r) }}</small></td>
                <td>₹{{ r.amountInr }}</td>
                <td><span class="badge" [class]="'badge ' + r.status">{{ r.status === 'created' ? 'pending' : r.status }}</span></td>
                <td><small>{{ (r.paidAt || r.createdAt) + 'Z' | date: 'dd MMM, HH:mm' }}</small></td>
              </tr>
            } @empty {
              <tr><td colspan="8" class="empty">No registrations yet.</td></tr>
            }
          </tbody>
        </table>
      </div>
    </div>
  `,
  styles: `
    .wrap { padding-top: 24px; padding-bottom: 32px; }
    .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 12px; margin-bottom: 16px; }
    .stats .card { padding: 16px; } .stats span { color: var(--muted); font-size: .85rem; display: block; }
    .stats strong { font-family: 'Bebas Neue', sans-serif; font-size: 2.2rem; font-weight: 400; }
    .settings { margin-bottom: 16px; } summary { cursor: pointer; font-weight: 600; }
    .check { display: flex; align-items: center; gap: 8px; margin: 4px 0 14px; } .check input { width: auto; }
    .saved { margin-left: 12px; color: var(--ok); font-size: .9rem; }
    .toolbar { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
    .toolbar input { flex: 1 1 220px; width: auto; } .toolbar select { width: auto; }
    .tablewrap { padding: 0; overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: .9rem; }
    th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid var(--line); vertical-align: top; }
    th { background: var(--green-100); font-size: .78rem; text-transform: uppercase; letter-spacing: .05em; }
    small { color: var(--muted); } .empty { text-align: center; color: var(--muted); padding: 28px; }
  `,
})
export class AdminDashboard implements OnInit {
  private api = inject(ApiService);
  rows = signal<Registration[]>([]);
  stats = signal<Stats | null>(null);
  settings = signal<Settings | null>(null);
  msg = signal('');
  q = ''; type = ''; status = '';

  ngOnInit() {
    this.load();
    this.api.stats().subscribe((s) => this.stats.set(s));
    this.api.settings().subscribe((s) => this.settings.set(s));
  }

  load() {
    this.api.registrations({ q: this.q, type: this.type, status: this.status }).subscribe((r) => this.rows.set(r));
  }

  summary(r: Registration) {
    const d = r.details;
    return r.type === 'player'
      ? [d['role'], d['battingStyle'], d['bowlingStyle'], d['age'] ? d['age'] + ' yrs' : ''].filter(Boolean).join(' · ')
      : [d['teamName'], d['captainName'] && 'Capt. ' + d['captainName'], d['city']].filter(Boolean).join(' · ');
  }

  save() {
    const s = this.settings();
    if (!s) return;
    this.api.saveSettings({ ...s, playerFee: Number(s.playerFee), teamFee: Number(s.teamFee) }).subscribe({
      next: () => { this.msg.set('Saved'); setTimeout(() => this.msg.set(''), 2500); },
      error: (e) => this.msg.set(e.error?.error || 'Could not save'),
    });
  }

  download() {
    this.api.csv().subscribe((blob) => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = 'mpl-registrations.csv'; a.click();
      URL.revokeObjectURL(url);
    });
  }
}
