import { Component, inject, signal, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DatePipe } from '@angular/common';
import { ApiService, Organiser, Registration, Settings, Stats } from '../../core/api.service';
import { AuthService } from '../../core/auth';

@Component({
  selector: 'app-admin-dashboard',
  imports: [FormsModule, DatePipe],
  templateUrl: './admin-dashboard.html',
  styleUrl: './admin-dashboard.css',
})
export class AdminDashboard implements OnInit {
  private api = inject(ApiService);
  readonly auth = inject(AuthService);
  rows = signal<Registration[]>([]);
  stats = signal<Stats | null>(null);
  settings = signal<Settings | null>(null);
  organisers = signal<Organiser[]>([]);
  msg = signal('');
  organiserUsername = '';
  organiserPassword = '';
  q = ''; type = ''; status = '';

  ngOnInit() {
    this.load();
    this.api.stats().subscribe({
      next: (s) => this.stats.set(s),
      error: (e) => this.msg.set(e.error?.error || 'Could not load dashboard statistics'),
    });
    this.api.settings().subscribe({
      next: (s) => this.settings.set(s),
      error: (e) => this.msg.set(e.error?.error || 'Could not load auction settings'),
    });
    if (this.auth.role() === 'admin') this.loadOrganisers();
  }

  load() {
    this.api.registrations({ q: this.q, type: this.type, status: this.status }).subscribe({
      next: (r) => this.rows.set(r),
      error: (e) => this.msg.set(e.error?.error || 'Could not load registrations'),
    });
  }

  loadOrganisers() {
    this.api.organisers().subscribe({
      next: (rows) => this.organisers.set(rows),
      error: (e) => this.msg.set(e.error?.error || 'Could not load organisers'),
    });
  }

  createOrganiser() {
    if (!this.organiserUsername.trim() || this.organiserPassword.length < 8) return;
    this.api.createOrganiser({
      username: this.organiserUsername.trim(),
      password: this.organiserPassword,
    }).subscribe({
      next: () => {
        this.organiserUsername = '';
        this.organiserPassword = '';
        this.msg.set('Organiser account created');
        this.loadOrganisers();
      },
      error: (e) => this.msg.set(e.error?.error || 'Could not create organiser account'),
    });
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
