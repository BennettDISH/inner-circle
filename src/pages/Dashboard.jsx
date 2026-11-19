import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../services/api';
import { capNear, CIRCLES_FULL, CIRCLES_MADE_FULL } from '../lib/limits';

// Heads-ups before the account's circle caps, from the list's `limits`.
function capNotes(limits) {
  const notes = [];
  const { circles, made } = limits || {};
  if (circles && capNear(circles)) {
    notes.push(circles.used >= circles.max
      ? CIRCLES_FULL
      : `You're in ${circles.used} of the ${circles.max} circles one account can be in.`);
  }
  if (made && capNear(made)) {
    notes.push(made.used >= made.max
      ? CIRCLES_MADE_FULL
      : `You've made ${made.used} of the ${made.max} circles one account can make.`);
  }
  return notes;
}

export default function Dashboard() {
  const [circles, setCircles] = useState([]);
  const [limits, setLimits] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    api.get('/api/circles')
      .then(data => { setCircles(data.circles || []); setLimits(data.limits || null); })
      .catch(err => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <div className="loading">Loading your circles...</div>;

  return (
    <div className="page">
      <div className="page-header">
        <h1 className="page-title">Your Circles</h1>
        <Link to="/circles/create" className="btn btn--primary">Create New Circle</Link>
      </div>

      {error && <div className="alert alert--error" role="alert">{error}</div>}
      {capNotes(limits).map(note => <div key={note} className="alert alert--warning">{note}</div>)}

      {circles.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state__icon" aria-hidden="true">⭕</div>
          <p className="empty-state__text">You haven't joined any circles yet.</p>
        </div>
      ) : (
        <div className="card-grid">
          {circles.map(circle => (
            <Link key={circle.id} to={`/circles/${circle.id}`} className="card">
              <h3 className="card__title">{circle.name}</h3>
              <p className="card__subtitle">{circle.description}</p>
              <div className="card__meta">
                <span className="badge badge--count">{circle.member_count} members</span>
                <span className="badge badge--count">{circle.listing_count} listings</span>
              </div>
            </Link>
          ))}
        </div>
      )}

      <div className="card-grid" style={{ marginTop: '2rem' }}>
        <div className="card">
          <h3 className="card__title">Have a join code?</h3>
          <p className="card__subtitle">Enter a code from a friend to join their circle.</p>
          <form style={{ marginTop: '1rem' }} onSubmit={(e) => {
            e.preventDefault();
            const code = e.target.code.value;
            api.post('/api/circles/join', { join_code: code })
              .then(() => window.location.reload())
              .catch(err => alert(err.message));
          }}>
            <div className="form-group">
              <input
                name="code"
                aria-label="Join code"
                placeholder="ENTER-CODE"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                style={{ textAlign: 'center', letterSpacing: '2px' }}
                required
              />
            </div>
            <button type="submit" className="btn btn--secondary btn--full">Join Circle</button>
          </form>
        </div>
      </div>
    </div>
  );
}
