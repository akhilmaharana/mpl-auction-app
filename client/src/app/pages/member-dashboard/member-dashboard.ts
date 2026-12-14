import { Component, inject, OnInit, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { ApiService, Registration } from '../../core/api.service';
import { AuthService } from '../../core/auth';

@Component({
  selector: 'app-member-dashboard',
  imports: [DatePipe],
  templateUrl: './member-dashboard.html',
  styleUrl: './member-dashboard.css',
})
export class MemberDashboard implements OnInit {
  private api = inject(ApiService);
  readonly auth = inject(AuthService);
  registrations = signal<Registration[]>([]);
  error = signal('');

  ngOnInit() {
    this.api.accountRegistrations().subscribe({
      next: (rows) => this.registrations.set(rows),
      error: (e) => this.error.set(e.error?.error || 'Could not load your registrations'),
    });
  }

  summary(registration: Registration) {
    const details = registration.details;
    return registration.type === 'player'
      ? [details['role'], details['battingStyle'], details['bowlingStyle'], details['age'] ? `${details['age']} yrs` : ''].filter(Boolean).join(' · ')
      : [details['teamName'], details['captainName'] && `Capt. ${details['captainName']}`, details['city']].filter(Boolean).join(' · ');
  }
}
