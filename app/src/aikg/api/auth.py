from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, Field

from ..auth import (
    LoginThrottle,
    client_ip,
    issue_token,
    read_token,
    require_session,
    verify_password,
)
from ..config import Settings
from .deps import get_settings

router = APIRouter(prefix="/api/auth", tags=["auth"])


class LoginRequest(BaseModel):
    password: str = Field(min_length=1, max_length=512)


def _throttle(request: Request) -> LoginThrottle:
    return request.app.state.throttle


@router.post("/login")
def login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    settings: Settings = Depends(get_settings),
) -> dict[str, bool]:
    throttle = _throttle(request)
    key = client_ip(request)

    retry_after = throttle.retry_after(key)
    if retry_after:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            "尝试次数过多，请稍后再试",
            headers={"Retry-After": str(retry_after)},
        )

    if not verify_password(payload.password, settings):
        throttle.failure(key)
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "密码错误")

    throttle.reset(key)
    token = issue_token(settings, request.app.state.secret)
    response.set_cookie(
        settings.cookie_name,
        token,
        max_age=settings.session_max_age,
        httponly=True,
        samesite="lax",
        secure=settings.cookie_secure,
        path="/",
    )
    return {"authenticated": True}


@router.post("/logout")
def logout(
    request: Request,
    response: Response,
    settings: Settings = Depends(get_settings),
) -> dict[str, bool]:
    response.delete_cookie(settings.cookie_name, path="/")
    return {"authenticated": False}


@router.get("/me")
def me(request: Request, settings: Settings = Depends(get_settings)) -> dict[str, bool]:
    token = request.cookies.get(settings.cookie_name)
    if not token:
        return {"authenticated": False}
    return {"authenticated": read_token(settings, request.app.state.secret, token) is not None}


@router.get("/session")
def session(principal: str = Depends(require_session)) -> dict[str, str]:
    return {"subject": principal}
